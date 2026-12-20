//go:build linux || darwin

package media

import (
	"os/exec"
	"syscall"
)

func configureProcess(command *exec.Cmd, priority string) {
	configureParentDeath(command)
	if command.Cancel != nil {
		command.Cancel = func() error { return command.Process.Signal(syscall.SIGTERM) }
	}
	if priority == "" || priority == "normal" || command.Err != nil {
		return
	}
	if nice, err := exec.LookPath("nice"); err == nil {
		level := "5"
		if priority == "low" {
			level = "10"
		}
		command.Args = append([]string{nice, "-n", level, command.Path}, command.Args[1:]...)
		command.Path = nice
	}
}

func containProcess(_ *exec.Cmd) (func(), error) { return func() {}, nil }
