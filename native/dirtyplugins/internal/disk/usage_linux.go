package disk

import "golang.org/x/sys/unix"

// Usage returns the size of the volume holding path and the space this user may fill.
func Usage(path string) (total, free uint64, err error) {
	var info unix.Statfs_t
	err = unix.Statfs(path, &info)
	size := uint64(info.Frsize)
	if size == 0 {
		size = uint64(info.Bsize)
	}
	return uint64(info.Blocks) * size, uint64(info.Bavail) * size, err
}
