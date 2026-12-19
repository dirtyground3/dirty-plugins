//go:build !hubprobe

package main

import "github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"

func run(mode string, request protocol.Request, from caller) (any, error) {
	return dispatch(mode, request, from)
}

// No standalone commands ship until the DirtyTasks port is complete.
func auxiliary() bool { return false }
