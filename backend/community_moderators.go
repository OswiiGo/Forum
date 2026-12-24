package main

import (
	"regexp"
	"slices"
)

// Bit positions are part of the persisted schema. Only append permissions.
var boardPermissions = []string{
	"pin", "lock", "edit", "delete", "move", "editReplies", "deleteReplies", "delegate", "readRestricted",
}

const (
	boardDelegate    int64 = 1 << 7
	boardGrantFields       = `SELECT m.id,m.category_id,m.user_id,m.grantor_id,m.permission_bits,u.name AS user_name,
        g.name AS grantor_name,g.role AS grantor_role,parent.permission_bits AS parent_bits
        FROM moderator_grants m JOIN users u ON u.id=m.user_id JOIN users g ON g.id=m.grantor_id
        LEFT JOIN moderator_grants parent ON parent.category_id=m.category_id AND parent.user_id=m.grantor_id`
	boardGrantRoute = "/api/admin/moderators"
)

var boardModeratorPath = regexp.MustCompile(`^/api/admin/moderators/(\d+)$`)

func boardAllPermissions() int64 { return (1 << len(boardPermissions)) - 1 }

func boardRights(bits int64) []string {
	rights := []string{}
	for i, name := range boardPermissions {
		if bits&(1<<i) != 0 {
			rights = append(rights, name)
		}
	}
	return rights
}

func boardParseRights(input any) int64 {
	names, ok := input.([]any)
	if !ok || len(names) == 0 || len(names) > len(boardPermissions) {
		invalid("permissions")
	}
	var bits int64
	for _, name := range names {
		i := slices.Index(boardPermissions, str(name))
		if i < 0 || bits&(1<<i) != 0 {
			invalid("permissions")
		}
		bits |= 1 << i
	}
	return bits
}

func moderationFor(db *DB, user M) []M {
	result := []M{}
	if user["role"] != "member" || flag(user["banned"]) {
		return result
	}
	for _, r := range db.All("SELECT category_id,permission_bits FROM moderator_grants WHERE user_id=? ORDER BY category_id", user["id"]) {
		result = append(result, M{"categoryId": r["category_id"], "permissions": boardRights(num(r["permission_bits"]))})
	}
	return result
}

func (f *board) singleGrant(id int64) M {
	row := f.DB.One(boardGrantFields+" WHERE m.id=?", id)
	// A delegated manager must not learn whether an out-of-scope grant exists.
	if !f.admin && num(row["grantor_id"]) != f.viewer {
		deny()
	}
	if row == nil {
		missing()
	}
	return row
}

func boardAllowed(row M) int64 {
	if row["grantor_role"] == "admin" {
		return boardAllPermissions()
	}
	return num(row["parent_bits"])
}

func (f *board) describeGrant(row M, descendants int) M {
	return M{
		"id": row["id"], "categoryId": row["category_id"],
		"user":               M{"id": row["user_id"], "name": row["user_name"]},
		"grantor":            M{"id": row["grantor_id"], "name": row["grantor_name"]},
		"permissions":        boardRights(num(row["permission_bits"])),
		"allowedPermissions": boardRights(boardAllowed(row)),
		"canManage":          f.admin || num(row["grantor_id"]) == f.viewer,
		"descendants":        descendants,
	}
}

func (f *board) grantLinks(categories []any, after int64) []M {
	if len(categories) == 0 {
		return nil
	}
	return f.DB.All(`SELECT id,user_id,grantor_id,category_id,permission_bits FROM moderator_grants
        WHERE category_id IN (`+boardMarkers(len(categories))+") AND id>? ORDER BY id", append(categories, after)...)
}

func (f *board) grantPage(rows []M) []M {
	// Immutable grantors and increasing IDs allow a reverse pass to count
	// descendants without recursive SQL or per-grant database queries.
	type link struct{ category, user int64 }
	counts := map[link]int{}
	categories := []any{}
	var first int64
	for _, r := range rows {
		if num(r["permission_bits"])&boardDelegate == 0 {
			continue
		}
		if id := num(r["id"]); first == 0 || id < first {
			first = id
		}
		if !slices.Contains(categories, r["category_id"]) {
			categories = append(categories, r["category_id"])
		}
	}
	links := f.grantLinks(categories, first)
	for i := len(links) - 1; i >= 0; i-- {
		r := links[i]
		cat := num(r["category_id"])
		counts[link{cat, num(r["grantor_id"])}] += 1 + counts[link{cat, num(r["user_id"])}]
	}
	result := make([]M, 0, len(rows))
	for _, r := range rows {
		result = append(result, f.describeGrant(r, counts[link{num(r["category_id"]), num(r["user_id"])}]))
	}
	return result
}

func (f *board) grantLimit(category int64) int64 {
	if f.admin {
		return boardAllPermissions()
	}
	row := f.DB.One("SELECT permission_bits FROM moderator_grants WHERE user_id=? AND category_id=?", f.viewer, category)
	limit := num(row["permission_bits"])
	if limit&boardDelegate == 0 {
		deny()
	}
	return limit
}

func (f *board) grantsList() M {
	page, category := f.page(), f.filterCategory()
	where := " WHERE 1=1"
	params := M{"n": boardPageSize, "offset": (page - 1) * boardPageSize}
	if category > 0 {
		f.grantLimit(category)
		params["category"] = category
		where += " AND m.category_id=:category"
	}
	if !f.admin {
		if f.DB.One("SELECT 1 FROM moderator_grants WHERE user_id=? AND (permission_bits & ?)<>0 LIMIT 1", f.viewer, boardDelegate) == nil {
			deny()
		}
		params["viewer"], params["delegate"] = f.viewer, boardDelegate
		where += ` AND EXISTS(SELECT 1 FROM moderator_grants access_grant
            WHERE access_grant.category_id=m.category_id AND access_grant.user_id=:viewer
            AND (access_grant.permission_bits & :delegate)<>0)`
	}
	total := f.DB.One("SELECT COUNT(*) AS n FROM moderator_grants m"+where, params)["n"]
	rows := f.DB.All(boardGrantFields+where+" ORDER BY m.id DESC LIMIT :n OFFSET :offset", params)
	return boardPage("grants", f.grantPage(rows), total, page, boardPageSize)
}

func (f *board) grantCandidates() M {
	category := idOf(f.query.Get("category"), "category")
	f.grantLimit(category)
	if f.DB.One("SELECT 1 FROM categories WHERE id=?", category) == nil {
		invalid("category")
	}
	page := f.page()
	params := M{"category": category, "q": keyOf(f.search()), "n": boardPageSize, "offset": (page - 1) * boardPageSize}
	// Moderator search is restricted to public names, never email.
	const from = ` FROM users u WHERE u.role='member' AND u.banned=0 AND instr(name_key,:q)
        AND NOT EXISTS(SELECT 1 FROM moderator_grants m WHERE m.user_id=u.id AND m.category_id=:category)`
	total := f.DB.One("SELECT COUNT(*) AS n"+from, params)["n"]
	rows := f.DB.All("SELECT u.id,u.name"+from+" ORDER BY u.id LIMIT :n OFFSET :offset", params)
	return boardPage("users", rows, total, page, boardPageSize)
}

// Reductions propagate only to descendants. A new permission never flows to
// a child without an explicit grant. Batch writes for long delegation chains.
func (f *board) updateBranch(root M, bits int64) int {
	remove, reduce := []any{}, []any{}
	kept := 0
	if num(root["permission_bits"])&boardDelegate != 0 {
		branch := map[int64]bool{num(root["user_id"]): true}
		for _, r := range f.grantLinks([]any{root["category_id"]}, num(root["id"])) {
			if !branch[num(r["grantor_id"])] {
				continue
			}
			branch[num(r["user_id"])] = true
			current := num(r["permission_bits"])
			if bits&boardDelegate == 0 || bits&current == 0 {
				remove = append(remove, r["id"])
			} else {
				kept++
				if bits&current != current {
					reduce = append(reduce, r["id"])
				}
			}
		}
	}
	if bits == 0 {
		remove = append(remove, root["id"])
	} else {
		f.DB.Exec("UPDATE moderator_grants SET permission_bits=? WHERE id=?", bits, root["id"])
	}
	for batch := range slices.Chunk(remove, 200) {
		f.DB.Exec("DELETE FROM moderator_grants WHERE id IN ("+boardMarkers(len(batch))+")", batch...)
	}
	for batch := range slices.Chunk(reduce, 200) {
		f.DB.Exec("UPDATE moderator_grants SET permission_bits=permission_bits & ? WHERE id IN ("+boardMarkers(len(batch))+")", append([]any{bits}, batch...)...)
	}
	return kept
}

func (f *board) revokeUser(id int64) {
	for _, grant := range f.DB.All("SELECT id,user_id,category_id,permission_bits FROM moderator_grants WHERE user_id=?", id) {
		f.updateBranch(grant, 0)
	}
}

func (f *board) createGrant() M {
	for name := range f.In {
		if name != "categoryId" && name != "userId" && name != "permissions" {
			invalid("grant")
		}
	}
	category := idOf(f.In["categoryId"], "categoryId")
	limit := f.grantLimit(category)
	target := idOf(f.In["userId"], "userId")
	bits := boardParseRights(f.In["permissions"])
	if target == f.viewer || bits&^limit != 0 {
		deny()
	}
	if f.DB.One("SELECT 1 FROM categories WHERE id=?", category) == nil {
		invalid("categoryId")
	}
	account := f.DB.One("SELECT role,banned FROM users WHERE id=?", target)
	if account["role"] != "member" || flag(account["banned"]) {
		invalid("userId")
	}
	if f.DB.One("SELECT 1 FROM moderator_grants WHERE user_id=? AND category_id=?", target, category) != nil {
		fail(409, "moderator_exists", "This user is already a moderator of this category.", "userId")
	}
	id := f.DB.Insert("INSERT INTO moderator_grants(user_id,grantor_id,category_id,permission_bits) VALUES(?,?,?,?)", target, f.viewer, category, bits)
	return M{"grant": f.describeGrant(f.singleGrant(id), 0)}
}

func (f *board) changeGrant(id int64) M {
	revoke := f.R.Method == "DELETE"
	for name := range f.In {
		if revoke || name != "permissions" {
			invalid("grant")
		}
	}
	row := f.singleGrant(id)
	f.grantLimit(num(row["category_id"]))
	if revoke {
		f.updateBranch(row, 0)
		return M{"ok": true}
	}
	bits := boardParseRights(f.In["permissions"])
	if bits&^boardAllowed(row) != 0 {
		deny()
	}
	kept := f.updateBranch(row, bits)
	row["permission_bits"] = bits
	return M{"grant": f.describeGrant(row, kept)}
}

func (f *board) moderatorRoute() M {
	needUser(f.C)
	if flag(f.User["banned"]) {
		deny()
	}
	path, method := f.R.URL.Path, f.R.Method
	if method == "GET" && path == boardGrantRoute {
		return f.grantsList()
	}
	if method == "GET" && path == boardGrantRoute+"/candidates" {
		return f.grantCandidates()
	}
	if method == "POST" && path == boardGrantRoute {
		return f.createGrant()
	}
	if match := boardModeratorPath.FindStringSubmatch(path); match != nil && (method == "PATCH" || method == "DELETE") {
		return f.changeGrant(idOf(match[1]))
	}
	missing()
	return nil
}
