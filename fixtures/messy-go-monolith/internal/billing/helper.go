package billing

import "strings"

// normalizeCurrency lives in the same Go package as engine.go and calls ComputeBaseFee.
// Same-package mutual calls must NEVER be misreported as a file cycle.
func normalizeCurrency(code string) string {
	trimmed := strings.TrimSpace(strings.ToUpper(code))
	if trimmed == "" {
		return "USD"
	}
	return trimmed
}

func computeAdjustedFee(amount int64, currency string) int64 {
	base := ComputeBaseFee(amount)
	if normalizeCurrency(currency) == "EUR" {
		return base + 25
	}
	return base
}
