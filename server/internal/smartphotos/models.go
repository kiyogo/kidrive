package smartphotos

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// DefaultModelSource is where the two halves of the CLIP model come from.
const DefaultModelSource = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/"

// modelFiles maps the name a client asks for onto the name upstream. Names are
// looked up here and never joined onto a path as given.
var modelFiles = []struct{ name, upstream string }{
	{"clip-image.onnx", "vision_model_quantized.onnx"},
	{"clip-text.onnx", "text_model_quantized.onnx"},
}

const maxModelBytes = 400 << 20

var hexSHA256 = regexp.MustCompile(`^[0-9a-f]{64}$`)

// ModelStatus is what a client shows while the model is being fetched.
type ModelStatus struct {
	Ready       bool  `json:"ready"`
	Downloading bool  `json:"downloading"`
	DoneBytes   int64 `json:"done_bytes"`
	Failed      bool  `json:"failed"`
}

type modelStore struct {
	dir    string
	source string
	mu     sync.Mutex
	cancel context.CancelFunc
	wg     sync.WaitGroup
	done   int64
	failed bool
}

func newModelStore(dir string) *modelStore { return &modelStore{dir: dir, source: DefaultModelSource} }

// SetModelSource points the download somewhere else, for a mirror or a test.
func (s *Service) SetModelSource(url string) {
	s.models.mu.Lock()
	defer s.models.mu.Unlock()
	s.models.source = strings.TrimSuffix(url, "/") + "/"
}

func (m *modelStore) ready() bool {
	for _, f := range modelFiles {
		if info, err := os.Stat(filepath.Join(m.dir, f.name)); err != nil || !info.Mode().IsRegular() {
			return false
		}
	}
	return true
}

// ModelStatus reports whether the model is on this server.
func (s *Service) ModelStatus() ModelStatus {
	m := s.models
	m.mu.Lock()
	defer m.mu.Unlock()
	return ModelStatus{Ready: m.ready(), Downloading: m.cancel != nil, DoneBytes: m.done, Failed: m.failed}
}

// StartModelDownload begins fetching the model in the background. Calling it
// while a download runs, or when the model is present, does nothing. Only an
// administrator may make the server fetch something from the internet.
func (s *Service) StartModelDownload(isAdmin bool) error {
	if !isAdmin {
		return ErrForbidden
	}
	m := s.models
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.cancel != nil || m.ready() {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Hour)
	m.cancel, m.done, m.failed = cancel, 0, false
	source := m.source
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		defer cancel()
		err := m.fetchAll(ctx, source)
		m.mu.Lock()
		defer m.mu.Unlock()
		m.cancel, m.failed = nil, err != nil
	}()
	return nil
}

// OpenModel returns one model file, ready to serve.
func (s *Service) OpenModel(name string) (*os.File, error) {
	for _, f := range modelFiles {
		if f.name == name {
			file, err := os.Open(filepath.Join(s.models.dir, f.name))
			if errors.Is(err, os.ErrNotExist) {
				return nil, ErrNotFound
			}
			return file, err
		}
	}
	return nil, ErrNotFound
}

func (m *modelStore) close() {
	m.mu.Lock()
	if m.cancel != nil {
		m.cancel()
	}
	m.mu.Unlock()
	m.wg.Wait()
}

func (m *modelStore) fetchAll(ctx context.Context, source string) error {
	if err := os.MkdirAll(m.dir, 0o755); err != nil {
		return err
	}
	for _, f := range modelFiles {
		target := filepath.Join(m.dir, f.name)
		if _, err := os.Stat(target); err == nil {
			continue
		}
		if err := m.fetch(ctx, source+f.upstream, target); err != nil {
			return err
		}
	}
	return nil
}

// fetch downloads to a temporary name and renames, so a half written file is
// never mistaken for the model.
func (m *modelStore) fetch(ctx context.Context, url, target string) error {
	var sum string
	note := func(h http.Header) {
		if v := strings.Trim(h.Get("X-Linked-Etag"), `"`); hexSHA256.MatchString(v) {
			sum = v
		}
	}
	client := &http.Client{CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 5 {
			return errors.New("too many redirects")
		}
		if via[0].URL.Scheme == "https" && req.URL.Scheme != "https" {
			return errors.New("refusing to leave https")
		}
		// the checksum is on the redirect, not on the file it leads to
		if req.Response != nil {
			note(req.Response.Header)
		}
		return nil
	}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	res, err := client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("the model source answered %s", res.Status)
	}
	note(res.Header)

	part, err := os.CreateTemp(m.dir, "download-*.part")
	if err != nil {
		return err
	}
	defer os.Remove(part.Name())
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(part, hash, counter{m}), io.LimitReader(res.Body, maxModelBytes+1))
	if err == nil {
		err = part.Sync()
	}
	if closeErr := part.Close(); err == nil {
		err = closeErr
	}
	switch {
	case err != nil:
		return err
	case n > maxModelBytes:
		return errors.New("the model is larger than expected")
	case res.ContentLength >= 0 && n != res.ContentLength:
		return errors.New("the download stopped early")
	case sum != "" && hex.EncodeToString(hash.Sum(nil)) != sum:
		return errors.New("the model does not match its checksum")
	}
	return os.Rename(part.Name(), target)
}

type counter struct{ m *modelStore }

func (c counter) Write(p []byte) (int, error) {
	c.m.mu.Lock()
	c.m.done += int64(len(p))
	c.m.mu.Unlock()
	return len(p), nil
}
