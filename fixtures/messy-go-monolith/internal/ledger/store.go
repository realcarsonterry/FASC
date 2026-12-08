package ledger

// LedgerEntry represents an immutable accounting entry.
type LedgerEntry struct {
	AccountID   string
	AmountCents int64
}

// RecordEntry builds a ledger entry for a settled billing amount.
func RecordEntry(accountID string, amountCents int64) LedgerEntry {
	if amountCents < 0 {
		amountCents = 0
	}
	return LedgerEntry{
		AccountID:   accountID,
		AmountCents: amountCents,
	}
}
