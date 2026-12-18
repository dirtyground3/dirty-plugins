//go:build !hubprobe

package main

import (
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/hub"
	"github.com/dirtyground3/dirty-plugins/native/dirtyplugins/internal/protocol"
)

func run(mode string, request protocol.Request, args []string) (any, error) {
	return hub.Run(mode, request, args[0])
}
