package main

import (
	"bufio"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/netip"
	"strconv"
	"strings"
)

// tunnel is a client's .conf, as amneziawg-go takes it.
type tunnel struct {
	addresses []netip.Addr
	dns       []netip.Addr
	mtu       int
	// The settings in amneziawg-go's own format (its UAPI).
	uapi string
}

// Keys of [Interface] whose value goes to amneziawg-go as it is.
var plain = map[string]string{
	"jc": "jc", "jmin": "jmin", "jmax": "jmax",
	"s1": "s1", "s2": "s2", "s3": "s3", "s4": "s4",
	"h1": "h1", "h2": "h2", "h3": "h3", "h4": "h4",
	"i1": "i1", "i2": "i2", "i3": "i3", "i4": "i4", "i5": "i5",
	"contentpaddingaddition": "content_padding_addition",
	"rekeyaftertime":         "rekey_after_time",
	"rekeytimeout":           "rekey_timeout",
	"rejectaftertime":        "reject_after_time",
	"keepalivetimeout":       "keepalive_timeout",
	"maxhandshakeattempts":   "max_handshake_attempts",
}

// parse reads a .conf with one [Peer]. A key it doesn't know is an error, as it is for the apps.
// Errors name keys and never quote a value: it may be a secret.
func parse(r io.Reader) (*tunnel, error) {
	t := &tunnel{mtu: 1420}
	var device, peer strings.Builder
	section, peers := "", 0
	lines := bufio.NewScanner(r)
	for n := 1; lines.Scan(); n++ {
		line, _, _ := strings.Cut(lines.Text(), "#")
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "[") {
			section = strings.ToLower(line)
			switch section {
			case "[interface]":
			case "[peer]":
				peers++
			default:
				return nil, fmt.Errorf("line %d: unknown section", n)
			}
			continue
		}
		key, value, found := strings.Cut(line, "=")
		if !found {
			return nil, fmt.Errorf("line %d: not a key and a value", n)
		}
		key, value = strings.ToLower(strings.TrimSpace(key)), strings.TrimSpace(value)
		var err error
		switch section {
		case "[interface]":
			err = t.setInterface(&device, key, value)
		case "[peer]":
			err = setPeer(&peer, key, value)
		default:
			err = fmt.Errorf("it is in no section")
		}
		if err != nil {
			return nil, fmt.Errorf("line %d, %s: %w", n, key, err)
		}
	}
	if err := lines.Err(); err != nil {
		return nil, err
	}
	if peers != 1 {
		return nil, fmt.Errorf("%d peers, not one", peers)
	}
	if len(t.addresses) == 0 {
		return nil, fmt.Errorf("no Address")
	}
	t.uapi = device.String() + peer.String()
	return t, nil
}

func (t *tunnel) setInterface(out *strings.Builder, key, value string) error {
	switch key {
	case "privatekey":
		return setKey(out, "private_key", value)
	case "headerprotectionkey":
		return setKey(out, "header_protection_key", value)
	case "address":
		for _, a := range list(value) {
			ip, _, _ := strings.Cut(a, "/")
			addr, err := netip.ParseAddr(ip)
			if err != nil {
				return fmt.Errorf("not an address")
			}
			t.addresses = append(t.addresses, addr)
		}
	case "dns":
		for _, a := range list(value) {
			addr, err := netip.ParseAddr(a)
			if err != nil {
				return fmt.Errorf("not an address")
			}
			t.dns = append(t.dns, addr)
		}
	case "mtu":
		mtu, err := strconv.Atoi(value)
		if err != nil {
			return fmt.Errorf("not a number")
		}
		t.mtu = mtu
	case "randomtrailers":
		return setSwitch(out, "random_trailers", value)
	case "disablecookies":
		return setSwitch(out, "disable_cookies", value)
	default:
		name, known := plain[key]
		if !known {
			return fmt.Errorf("unknown key")
		}
		fmt.Fprintf(out, "%s=%s\n", name, value)
	}
	return nil
}

func setPeer(out *strings.Builder, key, value string) error {
	switch key {
	case "publickey":
		return setKey(out, "public_key", value)
	case "presharedkey":
		return setKey(out, "preshared_key", value)
	case "endpoint":
		addr, err := net.ResolveUDPAddr("udp", value)
		if err != nil {
			return fmt.Errorf("can't resolve it")
		}
		at := addr.AddrPort()
		fmt.Fprintf(out, "endpoint=%s\n", netip.AddrPortFrom(at.Addr().Unmap(), at.Port()))
	case "allowedips":
		for _, a := range list(value) {
			fmt.Fprintf(out, "allowed_ip=%s\n", a)
		}
	case "persistentkeepalive":
		fmt.Fprintf(out, "persistent_keepalive_interval=%s\n", value)
	default:
		return fmt.Errorf("unknown key")
	}
	return nil
}

func list(value string) []string {
	var all []string
	for _, v := range strings.Split(value, ",") {
		if v = strings.TrimSpace(v); v != "" {
			all = append(all, v)
		}
	}
	return all
}

// setKey writes a base64 key in hex.
func setKey(out *strings.Builder, name, value string) error {
	raw, err := base64.StdEncoding.DecodeString(value)
	if err != nil || len(raw) != 32 {
		return fmt.Errorf("not a key")
	}
	fmt.Fprintf(out, "%s=%s\n", name, hex.EncodeToString(raw))
	return nil
}

func setSwitch(out *strings.Builder, name, value string) error {
	switch strings.ToLower(value) {
	case "on":
		fmt.Fprintf(out, "%s=true\n", name)
	case "off":
		fmt.Fprintf(out, "%s=false\n", name)
	default:
		return fmt.Errorf("neither on nor off")
	}
	return nil
}
