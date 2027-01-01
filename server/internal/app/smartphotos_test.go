package app_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestPhotoIndexBelongsToOneAccount(t *testing.T) {
	h := newHarness(t)
	admin := h.setupAdmin("owner", "a-long-password-1")
	other := h.invite(admin, "guest", "a-long-password-2")

	row := jsonMap{"node_id": "dataset:tank/test/a b.jpg", "data": jsonMap{"v": "1", "faces": []any{jsonMap{"g": 1}}}}
	admin.mustDo("PUT", "/api/v1/photo-index", jsonMap{"items": []any{row}}, nil, http.StatusNoContent)
	// a client that lost the reply sends the same thing again
	admin.mustDo("PUT", "/api/v1/photo-index", jsonMap{"items": []any{row}}, nil, http.StatusNoContent)

	var mine, theirs struct {
		Items []struct {
			NodeID string  `json:"node_id"`
			Data   jsonMap `json:"data"`
		} `json:"items"`
	}
	admin.mustDo("GET", "/api/v1/photo-index", nil, &mine, http.StatusOK)
	if len(mine.Items) != 1 || mine.Items[0].Data["v"] != "1" {
		t.Fatalf("the row did not come back: %+v", mine)
	}
	other.mustDo("GET", "/api/v1/photo-index", nil, &theirs, http.StatusOK)
	if len(theirs.Items) != 0 {
		t.Fatalf("another account can read the index: %+v", theirs)
	}
	if got := h.anonymous().do("GET", "/api/v1/photo-index", nil, nil); got != http.StatusUnauthorized {
		t.Fatalf("signed out read answered %d", got)
	}

	other.mustDo("PUT", "/api/v1/photo-index", jsonMap{"remove": []string{"dataset:tank/test/a b.jpg"}}, nil, http.StatusNoContent)
	admin.mustDo("GET", "/api/v1/photo-index", nil, &mine, http.StatusOK)
	if len(mine.Items) != 1 {
		t.Fatal("another account removed the row")
	}
}

func TestPhotoIndexPagesAndRefusesBadRows(t *testing.T) {
	h := newHarness(t)
	admin := h.setupAdmin("owner", "a-long-password-1")
	var items []any
	for i := range 5 {
		items = append(items, jsonMap{"node_id": fmt.Sprintf("n%d", i), "data": jsonMap{"i": i}})
	}
	admin.mustDo("PUT", "/api/v1/photo-index", jsonMap{"items": items}, nil, http.StatusNoContent)
	seen := 0
	for after := ""; ; {
		var page struct {
			Items []struct {
				NodeID string `json:"node_id"`
			} `json:"items"`
			HasMore bool `json:"has_more"`
		}
		admin.mustDo("GET", "/api/v1/photo-index?limit=2&after="+after, nil, &page, http.StatusOK)
		seen += len(page.Items)
		if !page.HasMore {
			break
		}
		after = page.Items[len(page.Items)-1].NodeID
	}
	if seen != 5 {
		t.Fatalf("paging returned %d of 5 rows", seen)
	}
	for _, bad := range []any{
		jsonMap{"node_id": "", "data": jsonMap{}},
		jsonMap{"node_id": "x", "data": "text"},
		jsonMap{"node_id": "x", "data": nil},
	} {
		admin.mustDo("PUT", "/api/v1/photo-index", jsonMap{"items": []any{bad}}, nil, http.StatusBadRequest)
	}
}

func TestForgettingFacesLeavesNothingBehind(t *testing.T) {
	h := newHarness(t)
	admin := h.setupAdmin("owner", "a-long-password-1")
	admin.mustDo("PUT", "/api/v1/photo-index", jsonMap{"items": []any{
		jsonMap{"node_id": "a", "data": jsonMap{"text": "keep", "faces": []any{1, 2}}},
	}}, nil, http.StatusNoContent)
	admin.mustDo("PUT", "/api/v1/photo-state", jsonMap{"faces": true, "people": jsonMap{"1": "Mai"}, "houses": jsonMap{"2": "Home"}}, nil, http.StatusNoContent)

	admin.mustDo("DELETE", "/api/v1/photo-index/faces", nil, nil, http.StatusNoContent)

	_, index := admin.getRaw("/api/v1/photo-index")
	if bytes.Contains(index, []byte("faces")) || !bytes.Contains(index, []byte("keep")) {
		t.Fatalf("index after forgetting: %s", index)
	}
	var state jsonMap
	admin.mustDo("GET", "/api/v1/photo-state", nil, &state, http.StatusOK)
	if state["people"] != nil || state["faces"] != false || state["houses"] == nil {
		t.Fatalf("state after forgetting: %v", state)
	}
}

func TestPhotoModelIsFetchedOnceByAnAdmin(t *testing.T) {
	h := newHarness(t)
	admin := h.setupAdmin("owner", "a-long-password-1")
	member := h.invite(admin, "guest", "a-long-password-2")

	body := bytes.Repeat([]byte("model"), 1000)
	sum := sha256.Sum256(body)
	tag := hex.EncodeToString(sum[:])
	corrupt := true
	source := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path[:3] != "/at" {
			w.Header().Set("X-Linked-Etag", `"`+tag+`"`)
			http.Redirect(w, r, "/at"+r.URL.Path, http.StatusFound)
			return
		}
		if corrupt {
			_, _ = w.Write([]byte("damaged"))
			return
		}
		_, _ = w.Write(body)
	}))
	defer source.Close()
	h.app.Photos.SetModelSource(source.URL)

	wait := func() (s struct{ Ready, Downloading, Failed bool }) {
		for range 200 {
			admin.mustDo("GET", "/api/v1/photo-model", nil, &s, http.StatusOK)
			if !s.Downloading {
				return s
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatal("the download never finished")
		return s
	}

	member.mustDo("POST", "/api/v1/photo-model", nil, nil, http.StatusForbidden)
	admin.mustDo("GET", "/api/v1/photo-model/clip-text.onnx", nil, nil, http.StatusNotFound)

	admin.mustDo("POST", "/api/v1/photo-model", nil, nil, http.StatusAccepted)
	if s := wait(); s.Ready || !s.Failed {
		t.Fatalf("a damaged model was accepted: %+v", s)
	}
	corrupt = false
	admin.mustDo("POST", "/api/v1/photo-model", nil, nil, http.StatusAccepted)
	if s := wait(); !s.Ready || s.Failed {
		t.Fatalf("the model did not arrive: %+v", s)
	}
	if code, got := member.getRaw("/api/v1/photo-model/clip-text.onnx"); code != http.StatusOK || !bytes.Equal(got, body) {
		t.Fatalf("a member got %d and %d bytes", code, len(got))
	}
	for _, name := range []string{"..%2Flocaldrive.sqlite", "other"} {
		if code, _ := member.getRaw("/api/v1/photo-model/" + name); code == http.StatusOK {
			t.Fatalf("%s was served", name)
		}
	}
}
