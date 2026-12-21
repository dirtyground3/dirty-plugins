package captions

import (
	"context"
	"database/sql"
	"fmt"
	"io"
	"strings"

	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/storage"
)

type service struct {
	client
	indexStore
	log io.Writer
}

func Run(ctx context.Context, mode string, request protocol.Request, root string, log io.Writer) (any, error) {
	// Mode validation happens before touching settings or the index.
	switch mode {
	case "captions", "indexStatus", "indexRefresh", "indexBootstrap", "indexAfterScan", "indexWorker", "indexHook", "indexCancel":
	default:
		return nil, publicError{captionError("Unsupported DirtyCaptions operation.")}
	}
	result, err := storage.WithDatabase(root, func(conn *sql.Conn, _ string) (any, error) {
		s := service{client{ctx, request.ServerConnection}, indexStore{conn}, log}
		return s.run(mode, request.Args)
	})
	if err != nil {
		return nil, publicError{err}
	}
	return result, nil
}

func (s service) run(mode string, args map[string]any) (any, error) {
	switch mode {
	case "captions":
		return s.playback(args)
	case "indexStatus":
		return s.status()
	case "indexRefresh":
		force, _ := args["force"].(bool)
		return s.refresh(force)
	case "indexBootstrap":
		return s.bootstrap()
	case "indexAfterScan":
		return s.afterScan(args)
	case "indexWorker":
		return s.worker(protocol.Text(args["token"]))
	case "indexHook":
		hook, _ := args["hookContext"].(map[string]any)
		return s.hook(hook)
	case "indexCancel":
		value, err := s.change(func(state *indexState) error { state.Cancel, state.Paused, state.Full = true, true, false; return nil })
		return value.public(), err
	}
	return nil, captionError("Unsupported DirtyCaptions operation.")
}

func digits(value string) bool {
	return value != "" && strings.IndexFunc(value, func(r rune) bool { return r < '0' || r > '9' }) < 0
}

func (s service) playback(args map[string]any) (playback, error) {
	id := protocol.Text(args["sceneId"])
	if !digits(id) {
		return playback{}, captionError("A scene ID is required.")
	}
	sc, err := s.scene(id)
	if err != nil {
		return playback{}, err
	}
	if sc == nil || len(sc.Files) == 0 {
		return playback{}, captionError("The scene has no playable file.")
	}
	fileID := protocol.Text(args["fileId"])
	if fileID == "" {
		fileID = sc.Files[0].ID
	}
	for _, f := range sc.Files {
		if f.ID == fileID {
			return s.playFile(id, f)
		}
	}
	return playback{}, captionError("The requested file does not belong to this scene.")
}

func (s service) playFile(sceneID string, file sceneFile) (playback, error) {
	out := playback{SceneID: sceneID, FileID: file.ID, Tracks: []captionTrack{}, Warnings: []string{}}
	settings, err := s.settings()
	if err != nil {
		return out, err
	}
	if settings.enabled {
		previous, err := s.file(file.ID)
		if err != nil {
			return out, err
		}
		known, err := s.cached(file, previous)
		if err != nil {
			return out, err
		}
		if known != nil && !known.Failed && !known.Any {
			return out, nil
		}
	}
	if _, err := statMedia(file.Path); err != nil {
		return out, captionError("The scene file is unavailable on the Stash server.")
	}
	tools, err := s.tools()
	if err != nil {
		return out, err
	}
	ffprobe, ffmpeg := tools.FFprobe(), tools.FFmpeg()
	if ffprobe == "" {
		return out, captionError("ffprobe is unavailable. Configure its path in Stash.")
	}
	if ffmpeg == "" {
		return out, captionError("ffmpeg is unavailable. Configure its path in Stash.")
	}
	err = out.load(s.ctx, ffprobe, ffmpeg, file.Path, s.log, func(streams []subtitleStream, original fileStat) {
		if !settings.enabled {
			return
		}
		if err := s.recordPlayback(sceneID, file, flags(streams), original); err != nil {
			protocol.Log(s.log, 'e', fmt.Sprintf("DirtyCaptions index update: %v", err))
		}
	})
	return out, err
}

func (s service) recordPlayback(sceneID string, file sceneFile, result StreamFlags, original fileStat) error {
	previous, err := s.file(file.ID)
	if err != nil {
		return err
	}
	if validRecord(file, file.identity(), previous) && !previous.Failed && *previous.StreamFlags == result {
		return nil
	}
	disk, err := fingerprint(file.Path)
	if err != nil {
		return err
	}
	if disk.fileStat != original {
		return nil
	}
	changed := false
	err = storage.Write(s.conn, func() error {
		settings, err := s.settings()
		if err != nil || !settings.enabled {
			return err
		}
		previous, err := s.file(file.ID)
		if err != nil {
			return err
		}
		if validRecord(file, file.identity(), previous) && !previous.Failed && *previous.StreamFlags == result {
			return nil
		}
		if err := s.storeFile(file, &fileRecord{StreamFlags: &result, Stash: file.identity(), Fingerprint: disk.json()}); err != nil {
			return err
		}
		changed = true
		return s.enqueue(sceneID)
	})
	if err != nil || !changed {
		return err
	}
	_, err = s.schedule()
	return err
}
