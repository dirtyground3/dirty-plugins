package hub

import "golang.org/x/sys/unix"

func readVolumeCapacity(path string) (uint64, error) {
	var info unix.Statfs_t
	err := unix.Statfs(path, &info)
	size := info.Frsize
	if size == 0 {
		size = info.Bsize
	}
	return uint64(info.Blocks) * uint64(size), err
}
