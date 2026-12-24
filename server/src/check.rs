//! What `nomoxcel check` adds: sats are never made or lost (INVARIANTS N3), and what belongs
//! together is seen together. Each line names a record by its id, never by what it holds.
//!
//! What came from the old app may already have differed there. Those rows are signed by the importer
//! and are left out where N3 says so.

use rusqlite::Connection;

use homebrew_server::State;

fn lines(c: &Connection, what: &str, sql: &str) -> rusqlite::Result<Vec<String>> {
    let mut st = c.prepare_cached(sql)?;
    let v = st.query_map([], |r| r.get::<_, String>(0))?.map(|id| Ok(format!("{what}: {}", id?))).collect();
    v
}

pub fn sats(_st: &State, c: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut out = vec![];
    for (what, sql) in [
        (
            "[N3] a held coin and its lots don't add up",
            "SELECT u.id FROM utxos u WHERE u.status = 'held' AND u.deleted_utc IS NULL AND u.purchase_group_id IS NOT NULL
                AND u.created_by NOT LIKE 'importer:%'
                AND u.amount_sats <> (SELECT COALESCE(SUM(a.sats), 0) FROM allocations a WHERE a.purchase_group_id = u.purchase_group_id AND a.deleted_utc IS NULL)",
        ),
        (
            "[N3] more is taken from a purchase than it has",
            "SELECT p.id FROM purchases p WHERE p.deleted_utc IS NULL AND p.created_by NOT LIKE 'importer:%'
                AND p.amount_sats < p.used_elsewhere_sats
                  + (SELECT COALESCE(SUM(a.sats + a.fees_sats), 0) FROM allocations a WHERE a.purchase_id = p.id AND a.deleted_utc IS NULL)",
        ),
        (
            "[N3] a transfer's sides don't add up",
            "SELECT t.id FROM transfers t WHERE t.deleted_utc IS NULL
                AND (SELECT COALESCE(SUM(amount_sats), 0) FROM transfer_inputs i WHERE i.transfer_id = t.id AND i.deleted_utc IS NULL)
                 <> t.network_fees_sats + (SELECT COALESCE(SUM(amount_sats), 0) FROM transfer_outputs o WHERE o.transfer_id = t.id AND o.deleted_utc IS NULL)",
        ),
        (
            "[N3] a sale and its coins don't add up",
            "SELECT s.id FROM spends s WHERE s.deleted_utc IS NULL
                AND NOT EXISTS (SELECT 1 FROM spend_inputs i WHERE i.spend_id = s.id AND i.deleted_utc IS NULL AND i.sats_disposed IS NULL)
                AND s.total_sats <> (SELECT COALESCE(SUM(sats_disposed), 0) FROM spend_inputs i WHERE i.spend_id = s.id AND i.deleted_utc IS NULL)",
        ),
        (
            "[N3] a sold coin and its lots don't add up",
            "SELECT i.id FROM spend_inputs i WHERE i.deleted_utc IS NULL AND i.sats_disposed IS NOT NULL
                AND EXISTS (SELECT 1 FROM spend_lots l WHERE l.spend_input_id = i.id AND l.deleted_utc IS NULL)
                AND i.sats_disposed <> (SELECT SUM(sats) FROM spend_lots l WHERE l.spend_input_id = i.id AND l.deleted_utc IS NULL)",
        ),
        (
            "[N3] two held coins share their lots",
            "SELECT purchase_group_id FROM utxos WHERE status = 'held' AND deleted_utc IS NULL AND purchase_group_id IS NOT NULL
              GROUP BY purchase_group_id HAVING count(*) > 1",
        ),
        (
            "[N3] lots of a coin that no held coin has",
            "SELECT g.id FROM purchase_groups g WHERE g.role = 'coin' AND g.deleted_utc IS NULL
                AND NOT EXISTS (SELECT 1 FROM utxos u WHERE u.purchase_group_id = g.id AND u.status = 'held' AND u.deleted_utc IS NULL)",
        ),
        (
            "[N3] a held coin's lots are deleted",
            "SELECT u.id FROM utxos u JOIN purchase_groups g ON g.id = u.purchase_group_id
              WHERE u.status = 'held' AND u.deleted_utc IS NULL AND g.deleted_utc IS NOT NULL",
        ),
        (
            "[N3] sold lots that no sale has",
            "SELECT g.id FROM purchase_groups g WHERE g.role = 'disposed' AND g.deleted_utc IS NULL
                AND NOT EXISTS (SELECT 1 FROM spend_inputs i WHERE i.disposed_group_id = g.id AND i.deleted_utc IS NULL)",
        ),
        (
            "[N3] a lot of a deleted purchase or group",
            "SELECT a.id FROM allocations a JOIN purchase_groups g ON g.id = a.purchase_group_id LEFT JOIN purchases p ON p.id = a.purchase_id
              WHERE a.deleted_utc IS NULL AND (g.deleted_utc IS NOT NULL OR p.deleted_utc IS NOT NULL)",
        ),
    ] {
        out.extend(lines(c, what, sql)?);
    }
    Ok(out)
}

/// Lots seen by other people than their purchase or their coin.
pub fn split_audiences(c: &Connection, household: Option<&str>) -> rusqlite::Result<Vec<String>> {
    let mut out = vec![];
    for (what, sql) in [
        (
            "[B2] a lot and its purchase are shared differently",
            "SELECT a.id FROM allocations a JOIN purchases p ON p.id = a.purchase_id
              WHERE a.deleted_utc IS NULL AND (?1 IS NULL OR a.household_id = ?1)
                AND (a.visibility <> p.visibility OR a.owner_user_id <> p.owner_user_id OR a.household_id <> p.household_id)",
        ),
        (
            "[B2] a coin and its lots are shared differently",
            "SELECT u.id FROM utxos u JOIN purchase_groups g ON g.id = u.purchase_group_id
              WHERE u.deleted_utc IS NULL AND u.status = 'held' AND (?1 IS NULL OR u.household_id = ?1)
                AND (u.visibility <> g.visibility OR u.owner_user_id <> g.owner_user_id)",
        ),
    ] {
        let mut st = c.prepare_cached(sql)?;
        let ids = st.query_map([household], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
        out.extend(ids.into_iter().map(|id| format!("{what}: {id}")));
    }
    Ok(out)
}

pub fn sharing(_st: &State, c: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut out = split_audiences(c, None)?;
    out.extend(lines(c, "[N12] a tax profile that isn't private", "SELECT id FROM tax_profiles WHERE visibility <> 'private'")?);
    Ok(out)
}
