"""optionchan との契約（AC-8 = 設計の AC25）。

- 静的: sql/*.sql が contract.py に宣言した列だけを宣言の順で SELECT し、宣言した Relation だけを読む
- 照合: 環境変数 OPTIONCHAN_SCHEMA_DIR（optionchan の固定コミット = api/contract/optionchan_commit.txt の
  schema/。Relation.schema_file はここからの相対パス = tokyo/*.json・cm/atm_cm_iv.json）があれば、宣言の各列が
  schema JSON にあり型が一致し、コードが非 NULL を前提にする列は REQUIRED。
  変数が無ければ skip（CI はリポジトリ変数 OPTIONCHAN_REPO があるときだけ渡す）。変数があるのに読めなければ fail
"""

import json
import os
import re
from pathlib import Path

import pytest
from conftest import API_ROOT, PKG_DIR

from simulator_api import contract

SCHEMA_DIR = os.environ.get("OPTIONCHAN_SCHEMA_DIR", "")
_SELECT = re.compile(r"^\s*SELECT\s+(.*?)\s+FROM\s+`\$\{project\}\.\$\{dataset\}\.(\w+)`", re.S | re.M)


def sql_text(name):
    text = (PKG_DIR / "sql" / f"{name}.sql").read_text(encoding="utf-8")
    return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("--"))


@pytest.mark.parametrize("name", contract.QUERY_NAMES)
def test_sql_selects_declared_columns(name):
    text = sql_text(name)
    m = _SELECT.search(text)
    assert m, name
    cols = tuple(c.strip() for c in m.group(1).split(","))
    assert cols == contract.column_names(name)
    assert m.group(2) == contract.RELATIONS[name].name
    assert "*" not in text
    # 読むのは宣言した 1 つだけ
    assert re.findall(r"`\$\{project\}\.\$\{dataset\}\.(\w+)`", text) == [contract.RELATIONS[name].name]


def test_sql_files_match_queries():
    assert sorted(p.stem for p in (PKG_DIR / "sql").glob("*.sql")) == sorted(contract.QUERY_NAMES)


def test_required_columns_are_declared():
    for rel in contract.RELATIONS.values():
        assert rel.required <= {c for c, _ in rel.columns}, rel.name


def test_schema_files_are_relative_to_schema_dir():
    # OPTIONCHAN_SCHEMA_DIR は schema/（tokyo と cm の両方を引く）
    for rel in contract.RELATIONS.values():
        assert re.fullmatch(r"(tokyo|cm)/\w+\.json", rel.schema_file), rel.name
    assert contract.RELATIONS["atm_cm_iv"].schema_file == "cm/atm_cm_iv.json"
    assert contract.RELATIONS["atm_cm_daily"].schema_file == "cm/atm_cm_iv.json"
    assert contract.RELATIONS["option_bars"].schema_file == "tokyo/option_price_hourly.json"


def test_outputs_are_declared_queries():
    assert set(contract.OUTPUTS) <= set(contract.QUERY_NAMES)
    assert contract.output_columns("latest_runs") == contract.RELATIONS["latest_runs"].columns
    assert [c for c, _ in contract.output_columns("atm_cm_iv")] == ["started_at", "open", "high", "low", "close",
                                                                    "last_at"]
    assert [c for c, _ in contract.output_columns("atm_cm_daily")] == [
        "day", "close_at", "iv30", "m1_last_trading_day", "m1_forward", "m2_last_trading_day", "m2_forward",
        "m1_iv", "m2_iv"]
    assert contract.RELATIONS["atm_cm_daily"].name == "atm_cm_iv"
    # option_bars（#319）は表の列をそのまま返す（OUTPUTS に無い）
    assert "option_bars" not in contract.OUTPUTS
    assert contract.output_columns("option_bars") == contract.RELATIONS["option_bars"].columns
    assert contract.RELATIONS["option_bars"].name == "option_price_hourly"


def test_pinned_commit_format():
    text = (API_ROOT / "contract" / "optionchan_commit.txt").read_text(encoding="ascii")
    assert re.fullmatch(r"[0-9a-f]{40}\n", text)


@pytest.mark.skipif(not SCHEMA_DIR, reason="OPTIONCHAN_SCHEMA_DIR（固定コミットの schema/）のときだけ")
@pytest.mark.parametrize("name", contract.QUERY_NAMES)
def test_contract_matches_optionchan_schema(name):
    rel = contract.RELATIONS[name]
    if rel.pending:
        pytest.skip(f"{rel.name} は optionchan の固定コミットにまだ無い（依頼中。#387）")
    path = Path(SCHEMA_DIR) / rel.schema_file
    assert path.is_file(), f"{rel.schema_file} が無い（OPTIONCHAN_SCHEMA_DIR を確認）"
    fields = {f["name"]: f for f in json.loads(path.read_text(encoding="utf-8"))}
    for col, typ in rel.columns:
        assert col in fields, f"{rel.name}.{col} が optionchan の schema に無い"
        assert fields[col]["type"] == typ, f"{rel.name}.{col}: {fields[col]['type']} != {typ}"
        if col in rel.required:
            assert fields[col].get("mode") == "REQUIRED", f"{rel.name}.{col} が REQUIRED でない"
        # 配列の列は REPEATED、ほかは REPEATED でない（#382。pnl・scenarios）
        repeated = fields[col].get("mode") == "REPEATED"
        assert repeated == (col in rel.repeated), f"{rel.name}.{col}: REPEATED の宣言が schema と違う"


def test_repeated_columns_are_declared():
    for rel in contract.RELATIONS.values():
        assert rel.repeated <= {c for c, _ in rel.columns}, rel.name
        assert not (rel.repeated & rel.required), rel.name


def test_jscc_relations():
    # #382: JSCC の 4 表（optionchan の #164）。pnl は 1 枚あたりの INTEGER の配列、scenarios は RECORD の配列
    names = {q: contract.RELATIONS[q].name for q in ("jscc_runs", "jscc_scenario_set", "jscc_parameter",
                                                     "jscc_scenario")}
    assert names == {"jscc_runs": "jscc_ingest_runs", "jscc_scenario_set": "jscc_var_scenario_set",
                     "jscc_parameter": "jscc_var_parameter", "jscc_scenario": "jscc_var_scenario"}
    sc = contract.RELATIONS["jscc_scenario"]
    assert dict(sc.columns)["pnl"] == "INTEGER" and sc.repeated == {"pnl"}
    assert dict(sc.columns)["strike_price"] == "NUMERIC"
    assert "instrument_code" not in dict(sc.columns)
    ss = contract.RELATIONS["jscc_scenario_set"]
    assert dict(ss.columns)["scenarios"] == "RECORD" and ss.repeated == {"scenarios"}
    for q in names:
        assert contract.RELATIONS[q].schema_file == f"tokyo/{names[q]}.json"
        assert q not in contract.OUTPUTS


def test_jscc_settlement_is_subset_of_scenario():
    # #415: 清算値の板は jscc_scenario と同じ表の列の部分集合（同じ型・必須。pnl・contract_size・aggregation_group は
    # 読まない）
    se, sc = contract.RELATIONS["jscc_settlement"], contract.RELATIONS["jscc_scenario"]
    assert se.name == sc.name and se.schema_file == sc.schema_file
    assert set(se.columns) <= set(sc.columns)
    assert {c for c, _ in se.columns} == {"jscc_run_id", "product_code", "contract_type", "put_call_type",
                                          "contract_period_code", "strike_price", "price"}
    assert se.required == sc.required & {c for c, _ in se.columns}
    assert not se.repeated and "jscc_settlement" not in contract.OUTPUTS


def test_no_pending_relations():
    # #387: optionchan #168 の表（jscc_var_scenario_factor）は固定コミット f8d90be に入った = 照合しない表は無い
    assert not [q for q, r in contract.RELATIONS.items() if r.pending]
    fr = contract.RELATIONS["jscc_factor"]
    assert fr.repeated == {"nodes", "r", "g"} and dict(fr.columns)["r"] == "FLOAT"
    assert dict(fr.columns)["check_median_rel"] == "FLOAT" and "check_median_rel" not in fr.required


@pytest.mark.skipif(not SCHEMA_DIR, reason="OPTIONCHAN_SCHEMA_DIR（固定コミットの schema/）のときだけ")
def test_jscc_scenario_set_nested_columns():
    # #382: コードは scenarios の中の scenario_type（'H' / 'S'）を読む（jscc.scenario_set）
    path = Path(SCHEMA_DIR) / contract.RELATIONS["jscc_scenario_set"].schema_file
    fields = {f["name"]: f for f in json.loads(path.read_text(encoding="utf-8"))}
    sub = {f["name"]: f for f in fields["scenarios"].get("fields", [])}
    assert sub["scenario_type"]["type"] == "STRING"
    assert sub["scenario_type"].get("mode") == "REQUIRED"


def _jscc_doc_tables() -> dict[str, list[list[str]]]:
    """docs/data-sources.md 7.8 の表（見出し `#### \\`表名\\`` ごとの行。セルは前後の空白を落とす）"""
    text = (API_ROOT.parent / "docs" / "data-sources.md").read_text(encoding="utf-8")
    m = re.search(r"^### 7\.8 .*?$(.*?)(?=^## |^### )", text, re.S | re.M)
    assert m, "docs/data-sources.md に 7.8 の節が無い"
    tables: dict[str, list[list[str]]] = {}
    current = None
    for line in m.group(1).splitlines():
        h = re.match(r"^#### `(\w+)`", line)
        if h:
            current = h.group(1)
            tables[current] = []
        elif current and line.startswith("| `"):
            tables[current].append([c.strip() for c in line.strip().strip("|").split("|")])
    return tables


def test_jscc_contract_doc_matches_relations():
    # #414（K18）: 利用者向けの JSCC の契約（data-sources 7.8）は contract.py の JSCC の Relation と同じ表・列・型・
    # 必須・配列。表ごとに、同じ表を読む Relation の列・必須・配列の和
    want: dict[str, dict[str, tuple[str, bool, bool]]] = {}
    for q, rel in contract.RELATIONS.items():
        if not q.startswith("jscc_"):
            continue
        cols = want.setdefault(rel.name, {})
        for col, typ in rel.columns:
            prev = cols.get(col)
            assert prev is None or prev[0] == typ, f"{rel.name}.{col} の型が Relation の間で違う"
            req = col in rel.required or (prev is not None and prev[1])
            rep = col in rel.repeated or (prev is not None and prev[2])
            cols[col] = (typ, req, rep)
    assert len(want) == 5
    tables = _jscc_doc_tables()
    assert set(tables) == set(want)
    for name, rows in tables.items():
        got = {}
        for row in rows:
            assert len(row) == 5, (name, row)
            col = row[0].strip("`")
            assert col not in got, f"{name}.{col} が 2 行ある"
            assert row[2] in ("必須", "—") and row[3] in ("配列", "—"), (name, row)
            got[col] = (row[1], row[2] == "必須", row[3] == "配列")
        assert got == want[name], name
