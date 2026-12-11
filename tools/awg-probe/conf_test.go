package main

import (
	"strings"
	"testing"
)

const key = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY="
const keyHex = "3031323334353637383961626364656630313233343536373839616263646566"

const conf = `[Interface]
PrivateKey = ` + key + `
Address = 10.77.0.2/32, fd00::2/128
DNS = 1.1.1.1, 1.0.0.1
MTU = 1280
Jc = 4
S1 = 12
H2 = 6-9
I1 = <b 0xc3><r 8>
HeaderProtectionKey = ` + key + `
RekeyAfterTime = 110-130
RandomTrailers = on

[Peer]
PublicKey = ` + key + `
PresharedKey = ` + key + `
Endpoint = 127.0.0.1:20000
AllowedIPs = 0.0.0.0/0, ::/0
PersistentKeepalive = 25
`

// The hub's 3.1 config (the golden test in sidecar/src/share.rs), in amneziawg-go's words.
func TestParse(t *testing.T) {
	got, err := parse(strings.NewReader(conf))
	if err != nil {
		t.Fatal(err)
	}
	want := "private_key=" + keyHex + "\njc=4\ns1=12\nh2=6-9\ni1=<b 0xc3><r 8>\nheader_protection_key=" + keyHex +
		"\nrekey_after_time=110-130\nrandom_trailers=true\npublic_key=" + keyHex + "\npreshared_key=" + keyHex +
		"\nendpoint=127.0.0.1:20000\nallowed_ip=0.0.0.0/0\nallowed_ip=::/0\npersistent_keepalive_interval=25\n"
	if got.uapi != want {
		t.Errorf("got\n%s\nwant\n%s", got.uapi, want)
	}
	if len(got.addresses) != 2 || len(got.dns) != 2 || got.mtu != 1280 {
		t.Errorf("addresses %v, dns %v, mtu %d", got.addresses, got.dns, got.mtu)
	}
}

func TestRefusals(t *testing.T) {
	for name, c := range map[string]string{
		"an unknown key":      strings.Replace(conf, "Jc", "Jx", 1),
		"a short key":         strings.Replace(conf, key, "c2hvcnQ=", 1),
		"a bad switch":        strings.Replace(conf, "= on", "= maybe", 1),
		"two peers":           conf + "[Peer]\nPublicKey = " + key + "\n",
		"no address":          strings.Replace(conf, "Address = 10.77.0.2/32, fd00::2/128\n", "", 1),
		"a key of no section": "Jc = 4\n" + conf,
	} {
		if _, err := parse(strings.NewReader(c)); err == nil {
			t.Errorf("%s was accepted", name)
		} else if strings.Contains(err.Error(), key) || strings.Contains(err.Error(), "c2hvcnQ=") {
			t.Errorf("%s: the error quotes a key: %v", name, err)
		}
	}
}
