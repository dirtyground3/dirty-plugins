package extractor

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

type options struct {
	root, policy                   string
	folders, dry                   bool
	bytesPerSecond, defaultSeconds float64
}

type setting struct {
	Default     any
	Min         float64
	DisplayName string
	Options     []struct{ Value string }
}

var definitions = func() map[string]setting {
	var out map[string]setting
	if err := json.Unmarshal([]byte(settingsJSON), &out); err != nil {
		panic(err)
	}
	return out
}()

func readOptions(raw map[string]json.RawMessage) (options, error) {
	values := make(map[string]any, len(raw))
	for key, data := range raw {
		var value any
		if err := json.Unmarshal(data, &value); err != nil {
			return options{}, err
		}
		values[key] = value
	}
	str := func(key string) string {
		if value := values[key]; value != nil && value != "" && value != false && value != float64(0) {
			return strings.TrimSpace(fmt.Sprint(value))
		}
		return definitions[key].Default.(string)
	}
	boolean := func(key string) bool {
		switch value := values[key].(type) {
		case nil:
			return definitions[key].Default.(bool)
		case bool:
			return value
		case float64:
			return value != 0
		case string:
			switch strings.ToLower(strings.TrimSpace(value)) {
			case "0", "false", "no", "off":
				return false
			}
			return value != ""
		case []any:
			return len(value) != 0
		case map[string]any:
			return len(value) != 0
		}
		return false
	}
	number := func(key string) (float64, error) {
		def := definitions[key]
		value := values[key]
		if value == nil || value == "" {
			return def.Default.(float64), nil
		}
		var result float64
		var err error
		switch v := value.(type) {
		case bool:
			if v {
				result = 1
			}
		case float64:
			result = v
		default:
			result, err = strconv.ParseFloat(strings.TrimSpace(fmt.Sprint(v)), 64)
		}
		if err != nil || math.IsNaN(result) || math.IsInf(result, 0) {
			return 0, fmt.Errorf("%s must be a number (received %v)", def.DisplayName, value)
		}
		if result < def.Min {
			return 0, fmt.Errorf("%s must be at least %g", def.DisplayName, def.Min)
		}
		return result, nil
	}
	root := str("destinationFolder")
	if root == "" {
		return options{}, errors.New("Set Destination folder under Settings > Plugins > DirtyFileExtractor first")
	}
	root = expandFolder(root)
	if info, err := os.Stat(root); err == nil && !info.IsDir() {
		return options{}, fmt.Errorf("Destination is not a folder: %s", root)
	}
	policy := strings.ToLower(str("collisionPolicy"))
	valid := false
	for _, item := range definitions["collisionPolicy"].Options {
		valid = valid || item.Value == policy
	}
	if !valid {
		return options{}, fmt.Errorf("File collision policy must be rename, skip, or overwrite (received %q)", policy)
	}
	speed, err := number("maxCopySpeedMBps")
	if err != nil {
		return options{}, err
	}
	seconds, err := number("defaultMarkerSeconds")
	if err != nil {
		return options{}, err
	}
	return options{root, policy, boolean("createSceneFolders"), boolean("dryRun"), speed * 1024 * 1024, seconds}, nil
}

var envFolder = regexp.MustCompile(`\$\{[^}]+\}|\$[A-Za-z0-9_]+`)
var windowsEnvFolder = regexp.MustCompile(`%[^%]+%`)

func expandFolder(path string) string {
	if path == "~" || strings.HasPrefix(path, "~/") || os.PathSeparator == '\\' && strings.HasPrefix(path, `~\`) {
		if home, err := os.UserHomeDir(); err == nil {
			path = home + path[1:]
		}
	}
	path = envFolder.ReplaceAllStringFunc(path, func(token string) string {
		key := token[1:]
		if strings.HasPrefix(key, "{") {
			key = key[1 : len(key)-1]
		}
		if value, ok := os.LookupEnv(key); ok {
			return value
		}
		return token
	})
	if os.PathSeparator == '\\' {
		path = windowsEnvFolder.ReplaceAllStringFunc(path, func(token string) string {
			if value, ok := os.LookupEnv(token[1 : len(token)-1]); ok {
				return value
			}
			return token
		})
	}
	return filepath.Clean(path)
}
