package billing

import "testing"

func TestProcessInvoice(t *testing.T) {
	engine := NewBillingEngine("USD")
	total, err := ProcessInvoice(engine, "acct-1", 1000)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if total != 1100 {
		t.Fatalf("expected 1100, got %d", total)
	}
}
