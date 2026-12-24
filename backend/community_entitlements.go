package main

// Free grants access only to general members. Keep any existing narrower
// restriction intact when reading a database created by another edition.
const canIssueGeneral = true
const generalMembershipColumn = ""
const boardTierJoin = ""
const boardTierName = ""

func entitled(member M, required any) bool   { return member != nil && required == nil }
func entitlementSQL(member, params M) string { return "t.required_plan_id IS NULL" }
func boardBeforeBan(db *DB, id int64)        {}
func boardTierFields(result, row M)          {}
func (f *board) requiredTier(current any, restricted bool) any {
	if current != nil && !restricted {
		deny()
	}
	if f.In["requiredPlanId"] != nil {
		invalid("requiredPlanId")
	}
	return current
}
