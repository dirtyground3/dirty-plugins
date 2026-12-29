package tasks

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"unsafe"

	"golang.org/x/sys/windows"
)

func TestDestinationCreationRights(t *testing.T) {
	root := t.TempDir()
	volume, err := windows.UTF16PtrFromString(filepath.VolumeName(root) + "\\")
	if err != nil {
		t.Fatal(err)
	}
	var flags uint32
	if err := windows.GetVolumeInformation(volume, nil, 0, nil, nil, &flags, nil, 0); err != nil {
		t.Fatal(err)
	}
	if flags&windows.FILE_PERSISTENT_ACLS == 0 {
		t.Skip("temporary volume does not support ACLs")
	}
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	// Give the test user full control except for one creation right.
	for _, tc := range []struct {
		name     string
		deny     uint32
		wantFile bool
	}{
		{"files-only", windows.FILE_APPEND_DATA, true},
		{"folders-only", windows.FILE_WRITE_DATA, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(root, tc.name)
			name, err := windows.UTF16PtrFromString(path)
			if err != nil {
				t.Fatal(err)
			}
			sddl := fmt.Sprintf("D:P(D;;0x%x;;;%s)(A;;FA;;;%[2]s)", tc.deny, user.User.Sid.String())
			sd, err := windows.SecurityDescriptorFromString(sddl)
			if err != nil {
				t.Fatal(err)
			}
			attr := windows.SecurityAttributes{SecurityDescriptor: sd}
			attr.Length = uint32(unsafe.Sizeof(attr))
			if err := windows.CreateDirectory(name, &attr); err != nil {
				t.Fatal(err)
			}
			if writable(path, false) != tc.wantFile || writable(path, true) == tc.wantFile {
				t.Fatalf("wrong permissions for %s", tc.name)
			}
		})
	}
	// Explorer marks customized folders read-only, which stops nobody from writing there.
	if err := os.Chmod(root, 0o555); err != nil {
		t.Fatal(err)
	}
	if !writable(root, false) || !writable(root, true) {
		t.Error("a folder with the read-only attribute counts as not writable")
	}
}
