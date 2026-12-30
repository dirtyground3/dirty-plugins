package tasks

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
)

var errEncodingLinks = encodingError("Symbolic links are not supported")

// encodingError is a message about one file or run that the panel shows.
type encodingError string

func (e encodingError) Error() string { return string(e) }

// reasonFor is an error as the panel shows it. The system's own errors name private paths.
func reasonFor(err error) string {
	var pathError *os.PathError
	var linkError *os.LinkError
	if errors.As(err, &pathError) || errors.As(err, &linkError) {
		return "The file is missing or cannot be read"
	}
	return err.Error()
}

// identifyFile reads a source file's identity. Links anywhere in the path and
// files with more than one name are refused: replacing them could change
// another name's content.
func identifyFile(path string) (sourceIdentity, error) {
	if err := checkEncodingPath(path); err != nil {
		return sourceIdentity{}, err
	}
	info, err := os.Stat(path)
	if err != nil {
		return sourceIdentity{}, err
	}
	volume, file, links, err := fileIdentity(path)
	if err != nil {
		return sourceIdentity{}, err
	}
	if !info.Mode().IsRegular() || links != 1 {
		return sourceIdentity{}, encodingError("Only unshared regular files are supported")
	}
	return sourceIdentity{Size: info.Size(), Mtime: info.ModTime().UnixNano(),
		Device: json.Number(strconv.FormatUint(volume, 10)), Inode: json.Number(file)}, nil
}

func checkEncodingPath(path string) error {
	for current := path; ; current = filepath.Dir(current) {
		if info, err := os.Lstat(current); err == nil && info.Mode()&os.ModeSymlink != 0 {
			return errEncodingLinks
		}
		if filepath.Dir(current) == current {
			break
		}
	}
	return nil
}

// quickHash fingerprints a file by its size and first and last MiB. With its
// identity it notices a change between preview and run without reading the whole file.
func quickHash(path string) (string, error) {
	const chunk = 1 << 20
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	size, err := file.Seek(0, io.SeekEnd)
	if err != nil {
		return "", err
	}
	hash := sha256.New()
	hash.Write([]byte(strconv.FormatInt(size, 10)))
	head := make([]byte, min(size, chunk))
	if _, err := file.ReadAt(head, 0); err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	hash.Write(head)
	if size > chunk {
		tail := make([]byte, min(size-chunk, chunk))
		if _, err := file.ReadAt(tail, max(chunk, size-chunk)); err != nil && !errors.Is(err, io.EOF) {
			return "", err
		}
		hash.Write(tail)
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// hashFile is the SHA-256 of a file's content. progress receives the fraction
// read after each block and can stop the read by returning an error.
func hashFile(path string, progress func(float64) error) (string, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return "", err
	}
	hash := sha256.New()
	buffer := make([]byte, 4<<20)
	var done int64
	for {
		n, err := file.Read(buffer)
		hash.Write(buffer[:n])
		done += int64(n)
		if progress != nil && n > 0 {
			if err := progress(min(1, float64(done)/float64(max(info.Size(), 1)))); err != nil {
				return "", err
			}
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", err
		}
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

// temporaryOutput is the journaled name of an operation's unpublished output.
func (op *encodingOperation) temporaryOutput() string {
	return filepath.Join(filepath.Dir(op.Source), ".dirty-tasks-"+op.ID+".tmp")
}

// cleanupOutput removes an operation's temporary output, and only a file with its journaled name.
func (op *encodingOperation) cleanupOutput() error {
	if op.Output == "" {
		return nil
	}
	if filepath.Base(op.ID) != op.ID || filepath.Clean(op.Output) != op.temporaryOutput() {
		return encodingError("Unrecognized temporary output")
	}
	if err := checkEncodingPath(filepath.Dir(op.Output)); err != nil {
		return err
	}
	if err := cleanupQuality(op.Output); err != nil {
		return err
	}
	if err := os.Remove(op.Output); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

// Quality samples use deterministic names beside the journaled temporary file.
// Remove only the possible samples and their directory.
func cleanupQuality(output string) error {
	dir := output + ".quality"
	info, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return encodingError("Unrecognized quality search directory")
	}
	for window := range len(qualitySamplePoints) {
		for crf := 14; crf <= 36; crf++ {
			path := filepath.Join(dir, strconv.Itoa(window)+"-"+strconv.Itoa(crf)+".mkv")
			if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
				return err
			}
		}
	}
	return os.Remove(dir)
}

// discardOutputs keeps the journaled name until removal succeeds, also for failed encodes.
func (op *encodingOperation) discardOutputs() bool {
	if err := op.cleanupOutput(); err != nil {
		op.CleanupPending = true
		return false
	}
	op.CleanupPending = false
	return true
}
