package hub

import (
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	volumeNameDOS  = 0
	volumeNameGUID = 1
	fileNameOpened = 8
)

var wNetGetConnection = windows.NewLazySystemDLL("mpr.dll").NewProc("WNetGetConnectionW")

func identifyVolume(path string) (sourceVolume, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return sourceVolume{}, err
	}
	name, err := windows.UTF16PtrFromString(extendedVolumePath(path))
	if err != nil {
		return sourceVolume{}, err
	}
	// Opening the target resolves links, mounted volumes and SUBST aliases together.
	handle, err := windows.CreateFile(name, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return sourceVolume{}, err
	}
	defer windows.CloseHandle(handle)
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(handle, &info); err != nil {
		return sourceVolume{}, err
	}
	resolved, err := finalVolumePath(handle, volumeNameGUID)
	if err != nil {
		// Network shares lack GUIDs. SMB can deny a normalized-path lookup when
		// a parent is inaccessible, even though the source directory can be read.
		resolved, err = finalVolumePath(handle, volumeNameDOS)
		if err != nil {
			resolved, err = finalVolumePath(handle, volumeNameDOS|fileNameOpened)
			if err != nil {
				return sourceVolume{}, err
			}
		}
	}
	return volumeLocation(resolved, info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0, mappedNetworkPath), nil
}

func finalVolumePath(handle windows.Handle, flags uint32) (string, error) {
	buffer := make([]uint16, 512)
	for {
		n, err := windows.GetFinalPathNameByHandle(handle, &buffer[0], uint32(len(buffer)), flags)
		if err != nil {
			return "", err
		}
		if int(n) < len(buffer) {
			return windows.UTF16ToString(buffer[:n]), nil
		}
		buffer = make([]uint16, n+1)
	}
}

func extendedVolumePath(path string) string {
	switch {
	case strings.HasPrefix(path, "\\\\?\\"), strings.HasPrefix(path, "\\\\.\\"):
		return path
	case strings.HasPrefix(path, "\\\\"):
		return "\\\\?\\UNC\\" + path[2:]
	default:
		return "\\\\?\\" + path
	}
}

func volumeLocation(path string, directory bool, networkPath func(string) (string, error)) sourceVolume {
	volume := filepath.VolumeName(path)
	if strings.HasPrefix(strings.ToLower(volume), "\\\\?\\unc\\") {
		volume = "\\\\" + volume[len("\\\\?\\UNC\\"):]
	} else if drive := strings.TrimPrefix(volume, "\\\\?\\"); len(drive) == 2 && drive[1] == ':' {
		if remote, err := networkPath(drive); err == nil {
			path = extendedVolumePath(filepath.Join(remote, strings.TrimLeft(path[len(volume):], "\\")))
			volume = filepath.VolumeName(remote)
		}
	}
	if !directory {
		path = filepath.Dir(path)
	}
	return sourceVolume{strings.ToLower(volume), path}
}

func mappedNetworkPath(drive string) (string, error) {
	name, err := windows.UTF16PtrFromString(drive)
	if err != nil {
		return "", err
	}
	size := uint32(512)
	for {
		buffer := make([]uint16, size)
		rc, _, _ := wNetGetConnection.Call(uintptr(unsafe.Pointer(name)),
			uintptr(unsafe.Pointer(&buffer[0])), uintptr(unsafe.Pointer(&size)))
		switch syscall.Errno(rc) {
		case 0:
			return windows.UTF16ToString(buffer), nil
		case windows.ERROR_MORE_DATA:
			continue
		default:
			return "", syscall.Errno(rc)
		}
	}
}

func readVolumeCapacity(path string) (uint64, error) {
	name, err := windows.UTF16PtrFromString(strings.TrimRight(path, "\\/") + "\\")
	if err != nil {
		return 0, err
	}
	var total uint64
	err = windows.GetDiskFreeSpaceEx(name, nil, &total, nil)
	return total, err
}
