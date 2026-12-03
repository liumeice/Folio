//! 属性/快照测试（T-39）：格式化与统计在随机输入上不 panic，代表性输入做快照。
use folio_core::format::{format_markdown, FormatOptions};
use folio_core::markdown::{headings, stats};
use proptest::prelude::*;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    #[test]
    fn format_never_panics(src in ".*") {
        let _ = format_markdown(&src, &FormatOptions::default());
    }

    #[test]
    fn stats_are_non_negative(src in ".*") {
        let (words, heads, secs) = stats(&src);
        prop_assert!(words >= 0);
        prop_assert!(heads >= 0);
        prop_assert!(secs >= 0);
        prop_assert!(heads >= secs);
    }

    #[test]
    fn headings_do_not_exceed_lines(src in ".*") {
        let lines = src.lines().count().max(1) as i64;
        prop_assert!(headings(&src).len() as i64 <= lines);
    }
}

#[test]
fn format_representative_snapshot() {
    let src = "# Title\n##Sub\n\n- item\n1.item\n>quote\n```JS\nlet x=1;\n```\n";
    let out = format_markdown(src, &FormatOptions::default());
    insta::assert_snapshot!(out.text);
}
