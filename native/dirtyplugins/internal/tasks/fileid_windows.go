package tasks

import (
	"math/big"
	"strconv"
	"unsafe"

	"golang.org/x/sys/windows"
)

// fileIdentity is the volume serial number and file index, which Windows keeps
// for a file across renames on its volume. Links are followed, as os.stat does.
func fileIdentity(path string) (volume uint64, file string, err error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, "", err
	}
	handle, err := windows.CreateFile(name, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return 0, "", err
	}
	defer windows.CloseHandle(handle)
	// FILE_ID_INFO requires an aligned buffer. It contains a 64-bit volume
	// serial followed by the low and high halves of a 128-bit file number.
	var id struct{ volume, low, high uint64 }
	if err := windows.GetFileInformationByHandleEx(handle, windows.FileIdInfo, (*byte)(unsafe.Pointer(&id)), uint32(unsafe.Sizeof(id))); err == nil {
		if id.high == 0 {
			return id.volume, strconv.FormatUint(id.low, 10), nil
		}
		number := new(big.Int).SetUint64(id.high)
		number.Lsh(number, 64).Or(number, new(big.Int).SetUint64(id.low))
		return id.volume, number.String(), nil
	}
	// Some older filesystems and network shares expose only the short ID.
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		return 0, "", err
	}
	return uint64(info.VolumeSerialNumber), strconv.FormatUint(uint64(info.FileIndexHigh)<<32|uint64(info.FileIndexLow), 10), nil
}

// The read-only attribute on a directory can just indicate Explorer
// customization. Check the right needed at the nearest existing directory.
func writable(path string, needsSubdirectory bool) bool {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return false
	}
	access := uint32(windows.FILE_WRITE_DATA) // FILE_ADD_FILE for a directory
	if needsSubdirectory {
		access = windows.FILE_APPEND_DATA // FILE_ADD_SUBDIRECTORY
	}
	handle, err := windows.CreateFile(name, access, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return false
	}
	windows.CloseHandle(handle)
	return true
}

// linkCount is the number of names a file has; links are followed.
func linkCount(path string) (uint32, error) {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return 0, err
	}
	handle, err := windows.CreateFile(name, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return 0, err
	}
	defer windows.CloseHandle(handle)
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		return 0, err
	}
	return info.NumberOfLinks, nil
}

func publishEncoding(source, destination string) error {
	from, err := windows.UTF16PtrFromString(source)
	if err != nil {
		return err
	}
	to, err := windows.UTF16PtrFromString(destination)
	if err != nil {
		return err
	}
	return windows.MoveFile(from, to)
}
