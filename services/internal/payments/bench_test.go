package payments

import (
	"sync/atomic"
	"testing"

	"github.com/google/uuid"

	"kvartal/services/internal/pg/pgtest"
)

// Many orders are paid at once by different customers in different shops, so
// only our own accounts can make them wait for each other.
func BenchmarkCaptureAndSettle(b *testing.B) {
	s := New(pgtest.New(b, Migrations))
	customers := make([]uuid.UUID, 200)
	for i := range customers {
		customers[i] = uuid.New()
		if _, err := s.TopUp(b.Context(), customers[i], customers[i].String(), 1<<40); err != nil {
			b.Fatal(err)
		}
	}
	var n atomic.Int64
	b.SetParallelism(8)
	b.ResetTimer()
	b.RunParallel(func(pb *testing.PB) {
		for pb.Next() {
			i := n.Add(1)
			c := Charge{uuid.New(), customers[i%200], i % 200, 1000}
			if _, err := s.Capture(b.Context(), c); err != nil {
				b.Fatal(err)
			}
			if err := s.Settle(b.Context(), c.OrderID); err != nil {
				b.Fatal(err)
			}
		}
	})
	b.ReportMetric(float64(b.N)/b.Elapsed().Seconds(), "orders/s")
}
