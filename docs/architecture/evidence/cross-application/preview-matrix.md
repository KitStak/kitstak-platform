# Protected Preview role matrix

December 13, 2026. See [V-005](../../VERIFICATION.md#v-005-preview-and-data-checks) for scope and retry handling. Status codes are in request order.

| Application | Synthetic role | Revision   | Authenticated session | Page HTTP responses | API HTTP responses  | Matches expected status sequence | Other organization markers |
| ----------- | -------------- | ---------- | --------------------- | ------------------- | ------------------- | -------------------------------- | -------------------------- |
| crm         | Accountant     | 0d21439ba6 | PASS                  | 200 200 200         | 200 200 404 404 200 | PASS                             | none observed              |
| crm         | Admin          | 0d21439ba6 | PASS                  | 200 200 200         | 200 200 200 404 200 | PASS                             | none observed              |
| crm         | Billing        | 0d21439ba6 | PASS                  | 200 200 200         | 404 404 404 404 404 | PASS                             | none observed              |
| crm         | Employee       | 0d21439ba6 | PASS                  | 200 200 200         | 200 200 404 404 200 | PASS                             | none observed              |
| crm         | Guest          | 0d21439ba6 | PASS                  | 200 200 200         | 403 404 404 404 403 | PASS                             | none observed              |
| crm         | Isolation      | 0d21439ba6 | PASS                  | 200 200 200         | 200 404 404 200 200 | PASS                             | none observed              |
| crm         | Manager        | 0d21439ba6 | PASS                  | 200 200 200         | 200 200 404 404 200 | PASS                             | none observed              |
| crm         | Owner          | 0d21439ba6 | PASS                  | 200 200 200         | 200 200 200 404 200 | PASS                             | none observed              |
| crm         | Viewer         | 0d21439ba6 | PASS                  | 200 200 200         | 200 200 404 404 200 | PASS                             | none observed              |
| crm         | Warehouse      | 0d21439ba6 | PASS                  | 200 200 200         | 404 404 404 404 404 | PASS                             | none observed              |
| pulse       | Accountant     | 3224a6fbbd | PASS                  | 200 200 200         | 403 403 403         | PASS                             | none observed              |
| pulse       | Admin          | 3224a6fbbd | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| pulse       | Billing        | 3224a6fbbd | PASS                  | 200 200 200         | 401 401 401         | PASS                             | none observed              |
| pulse       | Employee       | 3224a6fbbd | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| pulse       | Guest          | 3224a6fbbd | PASS                  | 200 200 200         | 403 403 403         | PASS                             | none observed              |
| pulse       | Isolation      | 3224a6fbbd | PASS                  | 200 200 200         | 200 200 404         | PASS                             | none observed              |
| pulse       | Manager        | 3224a6fbbd | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| pulse       | Owner          | 3224a6fbbd | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| pulse       | Viewer         | 3224a6fbbd | PASS                  | 200 200 200         | 403 403 403         | PASS                             | none observed              |
| pulse       | Warehouse      | 3224a6fbbd | PASS                  | 200 200 200         | 401 401 401         | PASS                             | none observed              |
| projects    | Accountant     | 0bd10faba8 | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| projects    | Admin          | 0bd10faba8 | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| projects    | Billing        | 0bd10faba8 | PASS                  | 200 200 200         | 401 401 401         | PASS                             | none observed              |
| projects    | Employee       | 0bd10faba8 | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| projects    | Guest          | 0bd10faba8 | PASS                  | 200 200 200         | 200 404 200         | PASS                             | none observed              |
| projects    | Isolation      | 0bd10faba8 | PASS                  | 200 200 200         | 200 404 200         | PASS                             | none observed              |
| projects    | Manager        | 0bd10faba8 | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| projects    | Owner          | 0bd10faba8 | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| projects    | Viewer         | 0bd10faba8 | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| projects    | Warehouse      | 0bd10faba8 | PASS                  | 200 200 200         | 401 401 401         | PASS                             | none observed              |
| wms         | Accountant     | a3285f921c | PASS                  | 200 200 200         | 403 403 403         | PASS                             | none observed              |
| wms         | Admin          | a3285f921c | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| wms         | Billing        | a3285f921c | PASS                  | 200 200 200         | 403 403 403         | PASS                             | none observed              |
| wms         | Employee       | a3285f921c | PASS                  | 200 200 200         | 200 403 200         | PASS                             | none observed              |
| wms         | Guest          | a3285f921c | PASS                  | 200 200 200         | 403 403 403         | PASS                             | none observed              |
| wms         | Isolation      | a3285f921c | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| wms         | Manager        | a3285f921c | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| wms         | Owner          | a3285f921c | PASS                  | 200 200 200         | 200 200 200         | PASS                             | none observed              |
| wms         | Viewer         | a3285f921c | PASS                  | 200 200 200         | 403 403 403         | PASS                             | none observed              |
| wms         | Warehouse      | a3285f921c | PASS                  | 200 200 200         | 200 403 200         | PASS                             | none observed              |
| portal      | Accountant     | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| portal      | Admin          | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| portal      | Billing        | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| portal      | Employee       | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| portal      | Guest          | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| portal      | Isolation      | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| portal      | Manager        | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| portal      | Owner          | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| portal      | Viewer         | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| portal      | Warehouse      | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| crew        | Accountant     | 6f7c89505c | PASS                  | 200 200 200         | 200 403             | PASS                             | none observed              |
| crew        | Admin          | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| crew        | Billing        | 6f7c89505c | PASS                  | 200 200 200         | 401 401             | PASS                             | none observed              |
| crew        | Employee       | 6f7c89505c | PASS                  | 200 200 200         | 200 403             | PASS                             | none observed              |
| crew        | Guest          | 6f7c89505c | PASS                  | 200 200 200         | 200 403             | PASS                             | none observed              |
| crew        | Isolation      | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| crew        | Manager        | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| crew        | Owner          | 6f7c89505c | PASS                  | 200 200 200         | 200 200             | PASS                             | none observed              |
| crew        | Viewer         | 6f7c89505c | PASS                  | 200 200 200         | 200 403             | PASS                             | none observed              |
| crew        | Warehouse      | 6f7c89505c | PASS                  | 200 200 200         | 200 403             | PASS                             | none observed              |
| ledger      | Accountant     | ff5f85507c | PASS                  | 200 200 200         | 200 200 200 200     | PASS                             | none observed              |
| ledger      | Admin          | ff5f85507c | PASS                  | 200 200 200         | 200 200 200 200     | PASS                             | none observed              |
| ledger      | Billing        | ff5f85507c | PASS                  | 200 200 200         | 401 401 401 401     | PASS                             | none observed              |
| ledger      | Employee       | ff5f85507c | PASS                  | 200 200 200         | 200 403 200 403     | PASS                             | none observed              |
| ledger      | Guest          | ff5f85507c | PASS                  | 200 200 200         | 403 403 403 403     | PASS                             | none observed              |
| ledger      | Isolation      | ff5f85507c | PASS                  | 200 200 200         | 200 200 200 200     | PASS                             | none observed              |
| ledger      | Manager        | ff5f85507c | PASS                  | 200 200 200         | 200 403 200 403     | PASS                             | none observed              |
| ledger      | Owner          | ff5f85507c | PASS                  | 200 200 200         | 200 200 200 200     | PASS                             | none observed              |
| ledger      | Viewer         | ff5f85507c | PASS                  | 200 200 200         | 403 403 403 403     | PASS                             | none observed              |
| ledger      | Warehouse      | ff5f85507c | PASS                  | 200 200 200         | 401 401 401 401     | PASS                             | none observed              |
