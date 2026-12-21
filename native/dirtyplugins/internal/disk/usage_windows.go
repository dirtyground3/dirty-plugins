// Package disk measures volumes.
package disk

import (
	"strings"

	"golang.org/x/sys/windows"
)

// Usage returns the size of the volume holding the folder path and the space this user may fill.
func Usage(path string) (total, free uint64, err error) {
	name, err := windows.UTF16PtrFromString(strings.TrimRight(path, "\\/") + "\\")
	if err != nil {
		return 0, 0, err
	}
	err = windows.GetDiskFreeSpaceEx(name, &free, &total, nil)
	return total, free, err
}
