// viewers opens many live maps at once and checks that everybody gets every
// picture in time.
package main

import (
	"bufio"
	"flag"
	"fmt"
	"log"
	"net/http"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

func main() {
	url := flag.String("url", "http://site/api/live", "live stream")
	n := flag.Int("n", 1000, "viewers")
	seconds := flag.Int("seconds", 20, "how long they watch")
	flag.Parse()

	client := &http.Client{Transport: &http.Transport{MaxIdleConnsPerHost: *n}}
	var refused, broken, connected atomic.Int64
	var mu sync.Mutex
	var gaps []time.Duration
	started := make(chan struct{})
	var ready, done sync.WaitGroup
	for i := range *n {
		ready.Add(1)
		done.Go(func() {
			time.Sleep(time.Duration(i) * 2 * time.Millisecond)
			resp, err := client.Get(*url)
			ready.Done()
			if err != nil || resp.StatusCode != 200 {
				refused.Add(1)
				return
			}
			defer resp.Body.Close()
			connected.Add(1)
			lines := bufio.NewReader(resp.Body)
			<-started
			var mine []time.Duration
			last := time.Now()
			for end := last.Add(time.Duration(*seconds) * time.Second); time.Now().Before(end); {
				line, err := lines.ReadString('\n')
				if err != nil {
					broken.Add(1)
					return
				}
				if strings.HasPrefix(line, "event: city") {
					mine = append(mine, time.Since(last))
					last = time.Now()
				}
			}
			mu.Lock()
			defer mu.Unlock()
			gaps = append(gaps, mine[min(3, len(mine)):]...) // the first ones waited in the buffer
		})
	}
	ready.Wait()
	close(started)
	done.Wait()
	if len(gaps) == 0 {
		log.Fatal("nobody saw anything")
	}
	slices.Sort(gaps)
	at := func(p float64) time.Duration { return gaps[int(float64(len(gaps)-1)*p)].Round(time.Millisecond) }
	fmt.Printf("%d viewers, refused %d, disconnected %d\npictures received %d, time between them: median %v, p99 %v, max %v\n",
		connected.Load(), refused.Load(), broken.Load(), len(gaps), at(.5), at(.99), at(1))
	if refused.Load()+broken.Load() > 0 || at(.99) > 2500*time.Millisecond {
		log.Fatal("CHECK FAILED")
	}
	fmt.Println("CHECK PASSED")
}
