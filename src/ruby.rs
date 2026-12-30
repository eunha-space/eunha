//! What Ruby's own methods make of a value, for code that must read or write
//! it as Mastodon does.
//!
//! Only Ruby's behaviour goes here. What Rails adds (`params` casts, `blank?`,
//! `squish`) stays where it is used, the casts in
//! [`crate::http::extractors::rails`].
//!
//! Mastodon: none

/// What `String#to_i` and `String#to_f` skip before a number.
const WHITESPACE: [char; 6] = ['\t', '\n', '\x0b', '\x0c', '\r', ' '];

/// `String#to_i`: the leading integer, or zero. A single `_` may stand
/// between two digits. Ruby's integers have no bounds; one that does not fit
/// is the nearest that does.
pub fn to_i(s: &str) -> i64 {
    let s = s.trim_start_matches(WHITESPACE);
    let (negative, s) = match s.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, s.strip_prefix('+').unwrap_or(s)),
    };
    let mut value: i64 = 0;
    for digit in s[..digits(s)].bytes().filter(u8::is_ascii_digit) {
        let digit = i64::from(digit - b'0');
        value = value.saturating_mul(10);
        value = if negative {
            value.saturating_sub(digit)
        } else {
            value.saturating_add(digit)
        };
    }
    value
}

/// `String#to_f`: the leading number, with its fraction and exponent, or
/// zero.
pub fn to_f(s: &str) -> f64 {
    let s = s.trim_start_matches(WHITESPACE);
    let sign = usize::from(s.starts_with(['+', '-']));
    let whole = digits(&s[sign..]);
    let mut end = sign + whole;
    let mut fraction = 0;
    if let Some(rest) = s[end..].strip_prefix('.') {
        fraction = digits(rest);
        end += 1 + fraction;
    }
    if whole + fraction == 0 {
        return 0.0;
    }
    if let Some(rest) = s[end..].strip_prefix(['e', 'E']) {
        let sign = usize::from(rest.starts_with(['+', '-']));
        let exponent = digits(&rest[sign..]);
        if exponent > 0 {
            end += 1 + sign + exponent;
        }
    }
    s[..end].replace('_', "").parse().unwrap_or(0.0)
}

/// How many bytes of digits `s` starts with, counting a single `_` between
/// two of them.
fn digits(s: &str) -> usize {
    let bytes = s.as_bytes();
    let digit = |i: usize| bytes.get(i).is_some_and(u8::is_ascii_digit);
    let mut end = 0;
    while digit(end) || (end > 0 && bytes.get(end) == Some(&b'_') && digit(end + 1)) {
        end += 1;
    }
    end
}

/// `String#strip`: ASCII whitespace and NUL taken off both ends.
pub fn strip(s: &str) -> &str {
    s.trim_matches(|c| c == '\0' || WHITESPACE.contains(&c))
}

/// `Time#to_s` of a UTC time, which `TimeWithZone#to_s` gives too.
pub fn time_to_s(time: chrono::NaiveDateTime) -> String {
    time.format("%Y-%m-%d %H:%M:%S UTC").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    // The expected values of `to_i` and `to_f` are what Ruby answered.

    #[test]
    fn to_i_reads_the_leading_integer() {
        for (given, expected) in [
            ("", 0),
            ("abc", 0),
            ("12abc", 12),
            ("360px", 360),
            ("100%", 100),
            ("0x1A", 0),
            ("-5", -5),
            ("+5", 5),
            ("- 5", 0),
            ("+-5", 0),
            (" 7", 7),
            ("\x0b7", 7),
            ("\u{a0}7", 0),
            ("1_000", 1000),
            ("1__0", 1),
            ("_1", 0),
            ("-_5", 0),
            ("1_", 1),
        ] {
            assert_eq!(to_i(given), expected, "{given:?}");
        }
    }

    #[test]
    fn to_i_stops_at_the_bounds() {
        assert_eq!(to_i("99999999999999999999"), i64::MAX);
        assert_eq!(to_i("-99999999999999999999"), i64::MIN);
        assert_eq!(to_i("-9223372036854775808"), i64::MIN);
    }

    #[test]
    fn to_f_reads_the_leading_number() {
        for (given, expected) in [
            ("", 0.0),
            ("abc", 0.0),
            ("1.5", 1.5),
            (".5", 0.5),
            ("-.5", -0.5),
            ("5.", 5.0),
            (".", 0.0),
            ("1.5.3", 1.5),
            ("+2", 2.0),
            ("- 2", 0.0),
            (" 3", 3.0),
            ("1e3", 1000.0),
            ("1e", 1.0),
            ("1e+2x", 100.0),
            ("1.e2", 100.0),
            (".e2", 0.0),
            ("1_0.5", 10.5),
            ("1__0.5", 1.0),
            ("1._5", 1.0),
            ("1.5_5", 1.55),
            ("_1", 0.0),
        ] {
            assert_eq!(to_f(given), expected, "{given:?}");
        }
    }

    #[test]
    fn strip_takes_ascii_whitespace_and_nul() {
        assert_eq!(strip("\0\t a b \r\n\0"), "a b");
        assert_eq!(strip("\u{a0}a"), "\u{a0}a");
    }
}
