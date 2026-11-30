package telemetry

import (
	"encoding/binary"
	"testing"
)

func TestParseRTTEvent(t *testing.T) {
	data := make([]byte, rttEventSize)
	binary.LittleEndian.PutUint32(data[0:], 42)
	binary.LittleEndian.PutUint32(data[4:], 0x0100007f)
	binary.LittleEndian.PutUint32(data[8:], 0x0200007f)
	binary.LittleEndian.PutUint32(data[12:], 0xffffffff) // padding must be ignored
	binary.LittleEndian.PutUint64(data[16:], 200_000_000)

	got := parseRTTEvent(data)
	want := RTTEvent{Pid: 42, SAddr: 0x0100007f, DAddr: 0x0200007f, RTTNs: 200_000_000}
	if got != want {
		t.Fatalf("parseRTTEvent() = %+v, want %+v", got, want)
	}
}
