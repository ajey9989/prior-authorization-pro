"""Seed SYNTHETIC demo inputs into Neon PostgreSQL (patients, provider, conditions, authorization requests).

* Idempotent: upserts by ID, safe to re-run.
* Inputs only: it never writes evaluations, decisions or audit events, so every outcome you
  see in the UI comes from the real pipeline.
* All people are fictional. Records are tagged source="synthetic_demo".

Usage (from backend/):  python -m scripts.seed_demo_data
"""
from app.db import pg
from app.db.repos import core as repo

PATIENTS = [
    ("DEMO_PT_001", "Alex", "Rivera", "1952-03-14", 74, "female", "M-DEMO-0001"),
    ("DEMO_PT_002", "Sam", "Okafor", "1948-11-02", 78, "male", "M-DEMO-0002"),
    ("DEMO_PT_003", "Jordan", "Lindqvist", "1957-07-21", 69, "female", "M-DEMO-0003"),
    ("DEMO_PT_004", "Taylor", "Nakamura", "1944-01-09", 82, "male", "M-DEMO-0004"),
]

CONDITIONS = {
    "DEMO_PT_001": [("G47.33", "Obstructive sleep apnea", "2025-06-01")],
    "DEMO_PT_002": [("J44.9", "Chronic obstructive pulmonary disease", "2019-04-10")],
    "DEMO_PT_003": [("M17.11", "Primary osteoarthritis, right knee", "2023-02-15")],
    "DEMO_PT_004": [("I10", "Essential hypertension", "2015-08-01")],
}

# (request_id, patient, hcpcs, [icd10], state, date, indication)
REQUESTS = [
    ("DEMO-AUTH-001", "DEMO_PT_001", "E0601", ["G47.33"], "CO", "2026-11-03", "Obstructive sleep apnea; CPAP requested."),
    ("DEMO-AUTH-002", "DEMO_PT_002", "E1390", ["J44.9"], "TX", "2026-11-10", "COPD with chronic hypoxemia; home oxygen concentrator requested."),
    ("DEMO-AUTH-003", "DEMO_PT_003", "97110", ["M17.11"], "CO", "2026-11-18", "Right knee osteoarthritis; outpatient physical therapy."),
    ("DEMO-AUTH-004", "DEMO_PT_004", "T9999", ["I10"], "CO", "2026-12-01", "Custom service code used to exercise the unsupported-code path."),
    ("DEMO-AUTH-005", "DEMO_PT_001", "E0601", ["G47.33"], None, "2026-12-05", "Same service with no service state, to exercise the missing-geography path."),
]


def main() -> None:
    with pg.session_scope() as s:  # one transaction: all-or-nothing
        for pid, fn, ln, dob, age, gender, member in PATIENTS:
            repo.upsert_patient({"patient_id": pid, "first_name": fn, "last_name": ln, "dob": dob, "age": age, "gender": gender,
                                 "insurance_plan": "Medicare Part B", "member_id": member, "source": "synthetic_demo"}, s)
        for pid, rows in CONDITIONS.items():
            have = {c["diagnosis_code"] for c in repo.patient_conditions(pid, s)}
            for code, name, onset in rows:
                if code not in have:
                    repo.add_patient_condition(pid, code, name, onset, session=s)
        repo.upsert_provider({"provider_id": "DEMO_PROV_001", "first_name": "Morgan", "last_name": "Ellis", "specialty": "Pulmonology",
                              "facility_name": "Demo Regional Medical Center", "network_status": "in-network"}, s)
        created = 0
        for rid, pid, code, icds, state, date, ind in REQUESTS:
            if repo.get_request(rid, s):
                continue
            repo.create_request({"authorization_id": rid, "patient_id": pid, "provider_id": "DEMO_PROV_001", "requested_service": {"code": code},
                                 "diagnosis_codes": icds, "request_date": date, "clinical_indication": ind, "state_code": state,
                                 "source": "synthetic_demo"}, s)
            created += 1
    print(f"Seeded {len(PATIENTS)} patients, 1 provider, {created} new requests (inputs only; no decisions).")


if __name__ == "__main__":
    main()
