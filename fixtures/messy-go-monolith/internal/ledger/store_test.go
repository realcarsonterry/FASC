package ledger

import "testing"

func TestRecordEntry(t *testing.T) {
	entry := RecordEntry("acct-1", 500)
	if entry.AccountID != "acct-1" || entry.AmountCents != 500 {
		t.Fatalf("unexpected entry: %+v", entry)
	}
}
