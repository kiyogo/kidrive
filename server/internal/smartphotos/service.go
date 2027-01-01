// Package smartphotos stores what photo search knows about an account's
// pictures, and keeps the search model on the server so each device does not
// have to fetch it from the internet.
//
// Nothing in here reads a picture. See migrations/0005_photo_index.sql.
package smartphotos

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/MultiX0/LocalDrive/server/internal/db"
)

var (
	// ErrInvalid is a request the client built wrongly.
	ErrInvalid = errors.New("smartphotos: invalid request")
	// ErrForbidden is an action only an administrator may take.
	ErrForbidden = errors.New("smartphotos: not allowed")
	// ErrNotFound is a model file that is unknown or not downloaded yet.
	ErrNotFound = errors.New("smartphotos: not found")
)

const (
	// MaxBatch is how many rows one Save accepts.
	MaxBatch = 100
	// MaxPage is the most rows one List returns.
	MaxPage = 1000

	maxNodeID = 2048
	maxRow    = 256 << 10
	maxState  = 512 << 10
	maxRows   = 500_000
)

// Entry is one picture's row. Data is opaque here: only clients read it.
type Entry struct {
	NodeID string          `json:"node_id"`
	Data   json.RawMessage `json:"data"`
}

// Service owns both tables and the model files.
type Service struct {
	database *db.DB
	models   *modelStore
}

// New returns a Service keeping model files under dir.
func New(database *db.DB, dir string) *Service {
	return &Service{database: database, models: newModelStore(dir)}
}

// Close stops a download that is still running.
func (s *Service) Close() { s.models.close() }

// List returns up to limit rows after the given node id, in node id order.
func (s *Service) List(ctx context.Context, userID, after string, limit int) ([]Entry, error) {
	if limit <= 0 || limit > MaxPage {
		limit = MaxPage
	}
	rows, err := s.database.Read().QueryContext(ctx,
		`SELECT node_id, data FROM photo_index WHERE user_id = ? AND node_id > ? ORDER BY node_id LIMIT ?`,
		userID, after, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Entry, 0, limit)
	for rows.Next() {
		var e Entry
		var data string
		if err := rows.Scan(&e.NodeID, &data); err != nil {
			return nil, err
		}
		e.Data = json.RawMessage(data)
		out = append(out, e)
	}
	return out, rows.Err()
}

// Save writes and removes rows in one transaction. Sending the same batch
// twice leaves the same result, so a client may retry freely.
func (s *Service) Save(ctx context.Context, userID string, put []Entry, remove []string) error {
	if len(put) > MaxBatch || len(remove) > MaxPage {
		return fmt.Errorf("%w: too many rows in one request", ErrInvalid)
	}
	for _, e := range put {
		if e.NodeID == "" || len(e.NodeID) > maxNodeID || len(e.Data) > maxRow || !isObject(e.Data) {
			return fmt.Errorf("%w: bad row", ErrInvalid)
		}
	}
	now := db.NowMillis()
	return s.database.Write(ctx, func(ctx context.Context, tx *sql.Tx) error {
		var count int
		if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM photo_index WHERE user_id = ?`, userID).Scan(&count); err != nil {
			return err
		}
		if count+len(put) > maxRows {
			return fmt.Errorf("%w: the photo index is full", ErrInvalid)
		}
		for _, id := range remove {
			if _, err := tx.ExecContext(ctx, `DELETE FROM photo_index WHERE user_id = ? AND node_id = ?`, userID, id); err != nil {
				return err
			}
		}
		for _, e := range put {
			if _, err := tx.ExecContext(ctx, `
				INSERT INTO photo_index (user_id, node_id, data, updated_at) VALUES (?, ?, ?, ?)
				ON CONFLICT (user_id, node_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
				userID, e.NodeID, string(e.Data), now); err != nil {
				return err
			}
		}
		return nil
	})
}

// State returns the account's names and choices, or an empty object.
func (s *Service) State(ctx context.Context, userID string) (json.RawMessage, error) {
	var data string
	err := s.database.Read().QueryRowContext(ctx, `SELECT data FROM photo_state WHERE user_id = ?`, userID).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return json.RawMessage(`{}`), nil
	}
	return json.RawMessage(data), err
}

// SaveState replaces the account's names and choices.
func (s *Service) SaveState(ctx context.Context, userID string, data json.RawMessage) error {
	if len(data) > maxState || !isObject(data) {
		return fmt.Errorf("%w: bad state", ErrInvalid)
	}
	return s.database.Write(ctx, func(ctx context.Context, tx *sql.Tx) error {
		_, err := tx.ExecContext(ctx, `
			INSERT INTO photo_state (user_id, data, updated_at) VALUES (?, ?, ?)
			ON CONFLICT (user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
			userID, string(data), db.NowMillis())
		return err
	})
}

// ForgetFaces removes every face from every row, and the groups and names
// built from them, in one step. It does not depend on a client working through
// the library, because "delete my face data" has to mean all of it.
func (s *Service) ForgetFaces(ctx context.Context, userID string) error {
	return s.database.Write(ctx, func(ctx context.Context, tx *sql.Tx) error {
		if _, err := tx.ExecContext(ctx,
			`UPDATE photo_index SET data = json_remove(data, '$.faces') WHERE user_id = ?`, userID); err != nil {
			return err
		}
		_, err := tx.ExecContext(ctx,
			`UPDATE photo_state SET data = json_set(json_remove(data, '$.people', '$.notSame'), '$.faces', json('false')) WHERE user_id = ?`, userID)
		return err
	})
}

func isObject(data json.RawMessage) bool {
	var v map[string]json.RawMessage
	return json.Unmarshal(data, &v) == nil && v != nil
}
