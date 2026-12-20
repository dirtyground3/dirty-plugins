package media

import (
	"os/exec"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

func configureProcess(command *exec.Cmd, priority string) {
	flags := uint32(windows.CREATE_NO_WINDOW)
	switch priority {
	case "low":
		flags |= windows.IDLE_PRIORITY_CLASS
	case "below":
		flags |= windows.BELOW_NORMAL_PRIORITY_CLASS
	}
	command.SysProcAttr = &syscall.SysProcAttr{CreationFlags: flags}
}

func containProcess(command *exec.Cmd) (func(), error) {
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	closeJob := func() { windows.CloseHandle(job) }
	limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation,
		uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		closeJob()
		return nil, err
	}
	var assignErr error
	err = command.Process.WithHandle(func(handle uintptr) {
		process := windows.Handle(handle)
		assignErr = windows.AssignProcessToJobObject(job, process)
		if assignErr != nil {
			// A short command can finish before assignment. Wait will still
			// retrieve its exit status from the original process handle.
			if state, err := windows.WaitForSingleObject(process, 0); err == nil && state == windows.WAIT_OBJECT_0 {
				assignErr = nil
			}
		}
	})
	if err != nil {
		closeJob()
		return nil, err
	}
	if assignErr != nil {
		closeJob()
		return nil, assignErr
	}
	return closeJob, nil
}
