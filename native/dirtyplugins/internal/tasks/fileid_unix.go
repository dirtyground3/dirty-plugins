//go:build linux || darwin

package tasks

import (
	"os"
	"strconv"

	"golang.org/x/sys/unix"
)

func publishEncoding(source, destination string) error { return os.Link(source, destination) }

// fileIdentity is the device and inode of a file. Links are followed, as os.stat does.
func fileIdentity(path string) (volume uint64, file string, err error) {
	var info unix.Stat_t
	if err := unix.Stat(path, &info); err != nil {
		return 0, "", err
	}
	return uint64(info.Dev), strconv.FormatUint(uint64(info.Ino), 10), nil
}

func writable(path string, _ bool) bool { return unix.Access(path, unix.W_OK) == nil }

// linkCount is the number of names a file has; links are followed.
func linkCount(path string) (uint32, error) {
	var info unix.Stat_t
	if err := unix.Stat(path, &info); err != nil {
		return 0, err
	}
	return uint32(info.Nlink), nil
}
