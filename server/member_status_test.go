package main

import (
	"testing"
	"time"
)

func TestMemberDevicesAcrossSessions(t *testing.T) {
	now := time.Now()
	phone := &peer{voice: true, member: participant{access: access{ID: "same", Role: "owner"}, asOf: now}}
	laptop := &peer{media: &mediaSession{}, member: participant{access: phone.member.access, asOf: now.Add(-time.Second)}}
	room := liveRoom{clients: map[*peer]bool{phone: true, laptop: true}}
	phone.setDevices(&deviceState{Mic: true, Camera: true})
	if phone.member.Devices.Camera {
		t.Fatal("voice-only member reported a camera")
	}
	laptop.setDevices(&deviceState{Camera: true, Speaker: true})
	if got := room.roster(); len(got) != 1 || *got[0].Devices != (deviceState{Mic: true, Camera: true, Speaker: true}) {
		t.Fatalf("incorrect combined devices: %+v", got)
	}
	laptop.member.Role = "member"
	laptop.setDevices(laptop.member.Devices)
	if room.roster()[0].Devices.Camera {
		t.Fatal("camera still active after permission revoked")
	}
	laptop.member.asOf = now.Add(-time.Minute)
	if room.roster()[0].Devices.Speaker {
		t.Fatal("stale session still active")
	}
	phone.setDevices(nil)
	if room.roster()[0].Devices != nil {
		t.Fatal("missing and stale reports should leave device state unknown")
	}
}
