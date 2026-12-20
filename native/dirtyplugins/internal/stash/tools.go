package stash

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const MediaToolsQuery = "{configuration{general{ffmpegPath ffprobePath configFilePath}}}"

type MediaConfiguration struct {
	Configuration struct {
		General struct {
			FFmpegPath     string
			FFprobePath    string
			ConfigFilePath string
		}
	}
}

func (c MediaConfiguration) FFmpeg() string {
	general := c.Configuration.General
	return findTool("ffmpeg", general.FFmpegPath, general.ConfigFilePath)
}

func (c MediaConfiguration) FFprobe() string {
	general := c.Configuration.General
	return findTool("ffprobe", general.FFprobePath, general.ConfigFilePath)
}

func findTool(name, configured, configFile string) string {
	if path := strings.TrimSpace(configured); path != "" {
		return path
	}
	if config := strings.TrimSpace(configFile); config != "" {
		if path, err := exec.LookPath(filepath.Join(filepath.Dir(config), name)); err == nil {
			return path
		}
	}
	if path, err := exec.LookPath(name); err == nil {
		return path
	}
	if home, err := os.UserHomeDir(); err == nil {
		if path, err := exec.LookPath(filepath.Join(home, ".stash", name)); err == nil {
			return path
		}
	}
	return ""
}
