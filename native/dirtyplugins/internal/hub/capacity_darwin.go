package hub

import "golang.org/x/sys/unix"

func readVolumeCapacity(path string) (uint64, error) {
	var info unix.Statfs_t
	err := unix.Statfs(path, &info)
	return uint64(info.Blocks) * uint64(info.Bsize), err
}
