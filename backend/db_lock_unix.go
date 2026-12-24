//go:build !windows

package main

import (
	"os"

	"golang.org/x/sys/unix"
)

// Ownership is tied to the open file, so a crashed installer never leaves
// a stale, manually removable setup lease.
func dbTryLease(f *os.File) bool {
	return unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB) == nil
}
