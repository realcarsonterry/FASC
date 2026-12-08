package main

import (
	"fmt"

	"example.com/messy-go/internal/billing"
	"example.com/messy-go/internal/ledger"
)

func main() {
	engine := billing.NewBillingEngine("USD")
	total, err := billing.ProcessInvoice(engine, "cust-1", 1200)
	if err != nil {
		fmt.Println("billing error:", err)
		return
	}
	entry := ledger.RecordEntry("cust-1", total)
	fmt.Println("recorded:", entry.AccountID, entry.AmountCents)
}
