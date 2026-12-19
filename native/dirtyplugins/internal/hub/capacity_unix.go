//go:build linux || darwin

package hub

import (
	"fmt"

	"golang.org/x/sys/unix"
)

func identifyVolume(path string) (sourceVolume, error) {
	var info unix.Stat_t
	err := unix.Stat(path, &info) // Follows symlinks to the source device.
	return sourceVolume{fmt.Sprint(info.Dev), path}, err
}
