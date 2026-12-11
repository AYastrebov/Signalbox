// awg-probe connects to an AmneziaWG or WireGuard server with a client's .conf and makes HTTP
// requests through the tunnel. The client is amneziawg-go on its userspace network stack, so it
// needs no root and leaves the machine's routes and DNS alone.
//
//	awg-probe client.conf https://api.ipify.org
//	awg-probe client.conf                # requests from standard input
//
// A request is a URL to get, or a number of bytes and a URL to post them to. Each is answered by
// one line of JSON. With requests as arguments, the exit status is 1 if any failed.
//
// Its speeds understate a real device's over the internet. The TCP it sends with is gVisor's, which
// recovers badly from loss: at 0.15% loss and a 20 ms round trip a 20 MB upload takes about 10 s,
// against a server shoes or gVisor alike, where the operating system's TCP is much faster. To
// measure a server, run the probe on it, with its loopback address as the endpoint.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/amnezia-vpn/amneziawg-go/v3/conn"
	"github.com/amnezia-vpn/amneziawg-go/v3/device"
	"github.com/amnezia-vpn/amneziawg-go/v3/tun/netstack"
)

type answer struct {
	Request string `json:"request"`
	OK      bool   `json:"ok"`
	Status  int    `json:"status,omitempty"`
	// Bytes received, and the first of them when they are text.
	Bytes int64  `json:"bytes"`
	Body  string `json:"body,omitempty"`
	Ms    int64  `json:"ms"`
	Error string `json:"error,omitempty"`
}

func main() {
	log.SetFlags(0)
	log.SetPrefix("awg-probe: ")
	timeout := flag.Duration("timeout", 30*time.Second, "for each request, the handshake included")
	flag.Usage = func() {
		fmt.Fprintln(flag.CommandLine.Output(), "usage: awg-probe [-timeout 30s] client.conf [URL | 'BYTES URL']...")
		flag.PrintDefaults()
	}
	flag.Parse()
	if flag.NArg() == 0 {
		flag.Usage()
		os.Exit(2)
	}
	client, down, err := connect(flag.Arg(0))
	if err != nil {
		log.Fatal(err)
	}
	defer down()

	out := json.NewEncoder(os.Stdout)
	if flag.NArg() == 1 {
		in := bufio.NewScanner(os.Stdin)
		for in.Scan() {
			if err := out.Encode(do(client, in.Text(), *timeout)); err != nil {
				log.Fatal(err)
			}
		}
		return
	}
	failed := false
	for _, request := range flag.Args()[1:] {
		a := do(client, request, *timeout)
		failed = failed || !a.OK
		if err := out.Encode(a); err != nil {
			log.Fatal(err)
		}
	}
	if failed {
		down()
		os.Exit(1)
	}
}

// connect brings up the tunnel of a .conf; the handshake is made by the first packet.
func connect(path string) (*http.Client, func(), error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, nil, err
	}
	defer file.Close()
	t, err := parse(file)
	if err != nil {
		return nil, nil, fmt.Errorf("%s: %w", path, err)
	}
	tun, stack, err := netstack.CreateNetTUN(t.addresses, t.dns, t.mtu)
	if err != nil {
		return nil, nil, err
	}
	dev := device.NewDevice(tun, conn.NewDefaultBind(), &device.Logger{
		Verbosef: device.DiscardLogf,
		Errorf:   log.Printf,
	})
	if err := dev.IpcSet(t.uapi); err != nil {
		dev.Close()
		return nil, nil, err
	}
	if err := dev.Up(); err != nil {
		dev.Close()
		return nil, nil, err
	}
	// A connection of its own for each request, so none outlives a change on the server.
	transport := &http.Transport{DialContext: stack.DialContext, DisableKeepAlives: true}
	return &http.Client{Transport: transport}, dev.Close, nil
}

func do(client *http.Client, request string, timeout time.Duration) (a answer) {
	a.Request = request
	start := time.Now()
	defer func() { a.Ms = time.Since(start).Milliseconds() }()
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	method, url, body := http.MethodGet, strings.TrimSpace(request), io.Reader(nil)
	size := int64(0)
	if n, rest, two := strings.Cut(url, " "); two {
		var err error
		if size, err = strconv.ParseInt(n, 10, 64); err != nil || size < 0 {
			a.Error = "not a number of bytes"
			return a
		}
		method, url, body = http.MethodPost, strings.TrimSpace(rest), io.LimitReader(zeros{}, size)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, body)
	if err != nil {
		a.Error = err.Error()
		return a
	}
	if body != nil {
		req.ContentLength = size
	}
	resp, err := client.Do(req)
	if err != nil {
		a.Error = err.Error()
		return a
	}
	defer resp.Body.Close()
	a.Status = resp.StatusCode
	var first strings.Builder
	a.Bytes, err = io.CopyN(&first, resp.Body, 200)
	if err == nil {
		var rest int64
		rest, err = io.Copy(io.Discard, resp.Body)
		a.Bytes += rest
	} else if err == io.EOF {
		err = nil
	}
	if strings.HasPrefix(resp.Header.Get("Content-Type"), "text/") {
		a.Body = strings.TrimSpace(first.String())
	}
	if err != nil {
		a.Error = err.Error()
		return a
	}
	a.OK = resp.StatusCode < 400
	return a
}

type zeros struct{}

func (zeros) Read(p []byte) (int, error) {
	clear(p)
	return len(p), nil
}
