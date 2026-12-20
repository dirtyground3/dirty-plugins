// Package media runs FFmpeg and ffprobe with OS-specific child containment.
package media

import (
	"os/exec"
	"time"
)

// Run starts a prepared command and waits for it. Build the command with
// exec.CommandContext to stop it on cancellation or deadline expiry.
func Run(command *exec.Cmd, priority string) error {
	configureProcess(command, priority)
	command.WaitDelay = 5 * time.Second
	if err := command.Start(); err != nil {
		return err
	}
	closeJob, err := containProcess(command)
	if err != nil {
		_ = command.Process.Kill()
		_ = command.Wait()
		return err
	}
	defer closeJob()
	return command.Wait()
}
