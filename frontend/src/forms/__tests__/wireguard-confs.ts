// docker-amneziawg's files as it writes them (root/defaults/server.conf, peer.conf and the init
// script's peers), with made-up keys: 32 fixed bytes each.
export const key = (n: number) => btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => (n * 7 + i * 3) % 251)))

export const SERVER_KEY = key(1)
export const PHONE = { private: key(2), public: key(3) }
export const LAPTOP = { private: key(4), public: key(5) }
export const PSK = key(6)
export const SERVER_PUBLIC = key(7)

const PARAMS = `Jc = 4
Jmin = 40
Jmax = 70
S1 = 86
S2 = 12
S3 = 33
S4 = 9
H1 = 1755269708-1755270708
H2 = 2101520157
H3 = 1829552136
H4 = 2016351429
I1 = <b 0xc700000001><r 16><t>
I2 =`

export const SERVER_CONF = `[Interface]
Address = 10.13.13.1,fdcc:ad94:bacf:61a3::1
ListenPort = 51820
PrivateKey = ${SERVER_KEY}
PostUp = iptables -A FORWARD -i %i -j ACCEPT; iptables -t nat -A POSTROUTING -o eth+ -j MASQUERADE
PostDown = iptables -D FORWARD -i %i -j ACCEPT
${PARAMS}

[Peer]
# peer_phone
PublicKey = ${PHONE.public}
PresharedKey = ${PSK}
AllowedIPs = 10.13.13.2/32,fdcc:ad94:bacf:61a3::2/128

[Peer]
# peer2
PublicKey = ${LAPTOP.public}
AllowedIPs = 10.13.13.3/32
PersistentKeepalive = 25
`

export const CLIENT_CONF = `[Interface]
Address = 10.13.13.2
PrivateKey = ${PHONE.private}
# ListenPort = 51820
DNS = 10.13.13.1
${PARAMS}

[Peer]
PublicKey = ${SERVER_PUBLIC}
PresharedKey = ${PSK}
Endpoint = vpn.example.com:443
AllowedIPs = 0.0.0.0/0, ::/0
`
