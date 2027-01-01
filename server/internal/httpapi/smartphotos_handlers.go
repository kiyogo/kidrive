package httpapi

import (
	"encoding/json"
	"net/http"

	"github.com/go-chi/chi/v5"

	mw "github.com/MultiX0/LocalDrive/server/internal/middleware"
	"github.com/MultiX0/LocalDrive/server/internal/models"
	"github.com/MultiX0/LocalDrive/server/internal/smartphotos"
)

func (a *API) handleListPhotoIndex(w http.ResponseWriter, r *http.Request) {
	userID, _ := caller(r)
	limit := intQuery(r, "limit", smartphotos.MaxPage)
	if limit <= 0 || limit > smartphotos.MaxPage {
		limit = smartphotos.MaxPage
	}
	items, err := a.photos.List(r.Context(), userID, r.URL.Query().Get("after"), limit)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "has_more": len(items) == limit})
}

type savePhotoIndexRequest struct {
	Items  []smartphotos.Entry `json:"items"`
	Remove []string            `json:"remove"`
}

func (a *API) handleSavePhotoIndex(w http.ResponseWriter, r *http.Request) {
	var req savePhotoIndexRequest
	if !decodeJSON(w, r, &req) {
		return
	}
	userID, _ := caller(r)
	if err := a.photos.Save(r.Context(), userID, req.Items, req.Remove); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) handleForgetPhotoFaces(w http.ResponseWriter, r *http.Request) {
	userID, _ := caller(r)
	if err := a.photos.ForgetFaces(r.Context(), userID); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) handleGetPhotoState(w http.ResponseWriter, r *http.Request) {
	userID, _ := caller(r)
	state, err := a.photos.State(r.Context(), userID)
	if err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (a *API) handleSavePhotoState(w http.ResponseWriter, r *http.Request) {
	var state json.RawMessage
	if !decodeJSON(w, r, &state) {
		return
	}
	userID, _ := caller(r)
	if err := a.photos.SaveState(r.Context(), userID, state); err != nil {
		a.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) handlePhotoModelStatus(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, a.photos.ModelStatus())
}

func (a *API) handleDownloadPhotoModel(w http.ResponseWriter, r *http.Request) {
	user, ok := mw.UserFrom(r.Context())
	if err := a.photos.StartModelDownload(ok && user.Role == models.RoleAdmin); err != nil {
		a.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusAccepted, a.photos.ModelStatus())
}

func (a *API) handlePhotoModelFile(w http.ResponseWriter, r *http.Request) {
	file, err := a.photos.OpenModel(chi.URLParam(r, "name"))
	if err != nil {
		a.fail(w, r, err)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		a.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Cache-Control", "private, max-age=31536000")
	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
}
