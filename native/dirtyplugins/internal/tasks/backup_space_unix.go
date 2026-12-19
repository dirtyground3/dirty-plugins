//go:build linux || darwin

package tasks

import "golang.org/x/sys/unix"

func freeBackupSpace(folder string) (uint64, error) {
	var info unix.Statfs_t
	err := unix.Statfs(folder, &info)
	return uint64(info.Bavail) * uint64(info.Bsize), err
}
