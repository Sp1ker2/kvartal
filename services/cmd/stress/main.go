// stress places orders on a running system while payments keep failing, then
// checks that no money and no goods were lost.
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math/rand/v2"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
)

var client = &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{MaxIdleConnsPerHost: 200}}

func call(method, url, key string, body, out any) int {
	data, _ := json.Marshal(body)
	req, err := http.NewRequest(method, url, bytes.NewReader(data))
	if err != nil {
		log.Fatal(err)
	}
	req.Header.Set("Idempotency-Key", key)
	resp, err := client.Do(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if out != nil {
		_ = json.NewDecoder(resp.Body).Decode(out)
	}
	return resp.StatusCode
}

func main() {
	orders := flag.String("orders", "http://orders:8000", "orders service")
	payments := flag.String("payments", "http://payments:8001", "payments service")
	n := flag.Int("n", 3000, "number of orders")
	parallel := flag.Int("parallel", 50, "buyers at the same time")
	flag.Parse()

	buyers := make([]uuid.UUID, 200)
	for i := range buyers {
		buyers[i] = uuid.New()
		if code := call("POST", fmt.Sprintf("%s/customers/%s/topup", *payments, buyers[i]), "",
			map[string]any{"reference": "stress", "amount": 1_000_000}, nil); code != 200 {
			log.Fatalf("top-up answered %d", code)
		}
	}
	stop := make(chan struct{})
	go func() {
		for {
			for _, mode := range []string{"lose_response", "refuse"} {
				call("POST", *payments+"/outage", "", map[string]any{"mode": mode, "seconds": 1}, nil)
				select {
				case <-stop:
					return
				case <-time.After(1500 * time.Millisecond):
				}
			}
		}
	}()

	started := time.Now()
	var placed, refused, failed, cancelled atomic.Int64
	jobs := make(chan int)
	var wg sync.WaitGroup
	for range *parallel {
		wg.Go(func() {
			for range jobs {
				shop := rand.Int64N(3) + 1
				first := rand.Int64N(4) + 1
				body := map[string]any{"customerId": buyers[rand.IntN(len(buyers))], "shopId": shop, "items": []map[string]int64{
					{"productId": shop*100 + first, "quantity": 1 + rand.Int64N(3)},
					{"productId": shop*100 + first%4 + 1, "quantity": 1}}}
				var order struct {
					ID string `json:"id"`
				}
				switch call("POST", *orders+"/api/orders", uuid.NewString(), body, &order) {
				case 201:
					placed.Add(1)
				case 409:
					refused.Add(1)
				default:
					failed.Add(1)
				}
				if order.ID != "" && rand.IntN(5) == 0 {
					if call("POST", *orders+"/api/orders/"+order.ID+"/cancel", "", nil, nil) == 200 {
						cancelled.Add(1)
					}
				}
			}
		})
	}
	for i := range *n {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	took := time.Since(started)
	close(stop)
	fmt.Printf("placed %d orders in %.1fs (%.0f/s), out of stock %d, failed %d, cancelled by customers %d\n",
		placed.Load(), took.Seconds(), float64(placed.Load())/took.Seconds(), refused.Load(), failed.Load(), cancelled.Load())

	for deadline := time.Now().Add(time.Minute); ; time.Sleep(300 * time.Millisecond) {
		var stock struct {
			OK        bool             `json:"ok"`
			HeldTotal int64            `json:"heldTotal"`
			Orders    map[string]int64 `json:"orders"`
			Unsent    int64            `json:"unsentEvents"`
		}
		var money struct {
			OK     bool  `json:"ok"`
			Escrow int64 `json:"escrow"`
		}
		call("GET", *orders+"/api/audit", "", nil, &stock)
		call("GET", *payments+"/audit", "", nil, &money)
		busy := stock.Orders["awaiting_payment"] + stock.Orders["cancelling"] + stock.Orders["delivered"] + stock.Unsent
		// The audits of two services are not taken at the same instant, and the
		// city may be trading too, so a mismatch counts only if it stays.
		if (stock.Orders == nil || busy > 0 || stock.HeldTotal != money.Escrow) && time.Now().Before(deadline) {
			continue
		}
		fmt.Printf("orders %v, all settled %.1fs after the start\nstock ok: %v, ledger ok: %v, paid orders %d = escrow %d\n",
			stock.Orders, time.Since(started).Seconds(), stock.OK, money.OK, stock.HeldTotal, money.Escrow)
		if !stock.OK || !money.OK || stock.HeldTotal != money.Escrow || busy > 0 || failed.Load() > 0 {
			log.Fatal("CHECK FAILED")
		}
		fmt.Println("CHECK PASSED")
		return
	}
}
