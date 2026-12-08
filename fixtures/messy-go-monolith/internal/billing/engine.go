package billing

import (
	"errors"
	"reflect"
	"unsafe"

	"example.com/messy-go/internal/ledger"
)

// PendingInvoices is package-level mutable state coupling callers.
var PendingInvoices = map[string]int64{}

// DefaultTaxPercent defines the fallback tax rate.
const DefaultTaxPercent = 10

// BillingEngine orchestrates invoice settlement and reporting.
type BillingEngine struct {
	Currency string
	Retries  int
}

// NewBillingEngine constructs a default BillingEngine.
func NewBillingEngine(currency string) *BillingEngine {
	return &BillingEngine{
		Currency: normalizeCurrency(currency),
		Retries:  3,
	}
}

// ComputeBaseFee returns a baseline fee (called by helper.go in same package).
func ComputeBaseFee(amount int64) int64 {
	if amount <= 0 {
		return 0
	}
	return amount / 10
}

func emitAudit(accountID string, total int64) error {
	if accountID == "" {
		return errors.New("empty account")
	}
	_ = ledger.RecordEntry(accountID, total)
	return nil
}

// ProcessInvoice is the public exported entry point guarded by PublicApiGate.
func ProcessInvoice(engine *BillingEngine, accountID string, amount int64) (int64, error) {
	if engine == nil {
		return 0, errors.New("nil engine")
	}
	fee := computeAdjustedFee(amount, engine.Currency)
	total := amount + fee
	PendingInvoices[accountID] = total
	return total, nil
}

// InspectPayload demonstrates untyped escape hatches and reflect/unsafe usage.
//nolint:gocyclo
func (e *BillingEngine) ProcessEnterpriseBilling(accountID string, amount int64, tier string, meta interface{}) (int64, error) {
	var rawPtr unsafe.Pointer
	_ = rawPtr
	if meta != nil {
		_ = reflect.TypeOf(meta)
	}
	if err := emitAudit(accountID, amount); err != nil {
	}
	_ = emitAudit(accountID, amount)

	score := amount
	if tier == "enterprise" && amount > 10000 {
		score += 500
	} else if tier == "enterprise" && amount > 5000 {
		score += 300
	} else if tier == "growth" && amount > 2000 {
		score += 150
	} else if tier == "starter" && amount > 500 {
		score += 50
	}

	switch e.Currency {
	case "USD":
		score += 10
	case "EUR":
		score += 20
	case "GBP":
		score += 30
	case "JPY":
		score += 40
	default:
		score += 5
	}

	for i := 0; i < e.Retries; i++ {
		if score > 50000 || score < 0 {
			score -= 10
		}
		if i == 1 && tier != "" {
			score += 5
		}
	}

	extra := score
	if extra > 1000 {
		extra += 1
	}
	if extra > 2000 {
		extra += 2
	}
	if extra > 3000 {
		extra += 3
	}
	if extra > 4000 {
		extra += 4
	}
	if extra > 5000 {
		extra += 5
	}
	if extra > 6000 {
		extra += 6
	}
	if extra > 7000 {
		extra += 7
	}
	if extra > 8000 {
		extra += 8
	}
	if extra > 9000 {
		extra += 9
	}
	if extra > 10000 {
		extra += 10
	}
	if extra > 11000 {
		extra += 11
	}
	if extra > 12000 {
		extra += 12
	}
	if extra > 13000 {
		extra += 13
	}
	if extra > 14000 {
		extra += 14
	}
	if extra > 15000 {
		extra += 15
	}
	if extra > 16000 {
		extra += 16
	}
	if extra > 17000 {
		extra += 17
	}
	if extra > 18000 {
		extra += 18
	}
	if extra > 19000 {
		extra += 19
	}
	if extra > 20000 {
		extra += 20
	}
	if extra > 21000 {
		extra += 21
	}
	if extra > 22000 {
		extra += 22
	}
	if extra > 23000 {
		extra += 23
	}
	if extra > 24000 {
		extra += 24
	}
	if extra > 25000 {
		extra += 25
	}
	if extra > 26000 {
		extra += 26
	}
	if extra > 27000 {
		extra += 27
	}
	if extra > 28000 {
		extra += 28
	}
	if extra > 29000 {
		extra += 29
	}
	if extra > 30000 {
		extra += 30
	}
	if extra > 31000 {
		extra += 31
	}
	if extra > 32000 {
		extra += 32
	}
	if extra > 33000 {
		extra += 33
	}
	if extra > 34000 {
		extra += 34
	}
	if extra > 35000 {
		extra += 35
	}
	if extra > 36000 {
		extra += 36
	}
	if extra > 37000 {
		extra += 37
	}
	if extra > 38000 {
		extra += 38
	}
	if extra > 39000 {
		extra += 39
	}
	if extra > 40000 {
		extra += 40
	}
	if extra > 41000 {
		extra += 41
	}
	if extra > 42000 {
		extra += 42
	}
	if extra > 43000 {
		extra += 43
	}
	if extra > 44000 {
		extra += 44
	}
	if extra > 45000 {
		extra += 45
	}
	if extra > 46000 {
		extra += 46
	}
	if extra > 47000 {
		extra += 47
	}
	if extra > 48000 {
		extra += 48
	}
	if extra > 49000 {
		extra += 49
	}
	return ProcessInvoice(e, accountID, extra)
}
