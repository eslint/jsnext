//! Escape decoding, for the few places the parser must compare decoded text.
//!
//! Port of the `decodeEscapes` half of `packages/jskit/src/parse/values.ts`.
//! The parser calls this only for identifier-like text (escaped keyword
//! checks, `"constructor"` key comparison), and always with
//! `isTemplate: false`.

use super::chars::*;

fn push_code_unit(out: &mut Vec<u16>, unit: u32) {
    out.push(unit as u16);
}

fn push_code_point(out: &mut Vec<u16>, point: u32) {
    if point > 0xffff && point <= 0x10ffff {
        let p = point - 0x10000;

        out.push(0xd800 + (p >> 10) as u16);
        out.push(0xdc00 + (p & 0x3ff) as u16);
    } else {
        out.push(point as u16);
    }
}

/// Decodes the backslash escapes in a raw string or identifier body, matching
/// the JavaScript implementation. A raw carriage return reads as the line
/// feed a template normalizes it to; no string or identifier can hold one.
pub fn decode_escapes(raw: &[u16]) -> Vec<u16> {
    if !raw.contains(&(CH_BACKSLASH as u16)) {
        return raw.to_vec();
    }

    let mut result: Vec<u16> = Vec::with_capacity(raw.len());
    let mut index = 0usize;
    let cc = |i: usize| -> i32 {
        if i < raw.len() {
            raw[i] as i32
        } else {
            -1
        }
    };

    while index < raw.len() {
        let code = raw[index] as i32;

        if code == CH_CR {
            result.push(CH_LF as u16);
            index += if cc(index + 1) == CH_LF { 2 } else { 1 };
            continue;
        }

        if code != CH_BACKSLASH {
            result.push(raw[index]);
            index += 1;
            continue;
        }

        index += 1;

        let escape = cc(index);

        match escape {
            c if c == CH_N_LOWER => {
                push_code_unit(&mut result, 0x0a);
                index += 1;
            }
            c if c == CH_T_LOWER => {
                push_code_unit(&mut result, 0x09);
                index += 1;
            }
            c if c == CH_R_LOWER => {
                push_code_unit(&mut result, 0x0d);
                index += 1;
            }
            c if c == CH_B_LOWER => {
                push_code_unit(&mut result, 0x08);
                index += 1;
            }
            c if c == CH_F_LOWER => {
                push_code_unit(&mut result, 0x0c);
                index += 1;
            }
            c if c == CH_V_LOWER => {
                push_code_unit(&mut result, 0x0b);
                index += 1;
            }
            c if c == CH_X_LOWER => {
                let value = parse_hex(raw, index + 1, index + 3);

                push_code_unit(&mut result, value);
                index += 3;
            }
            c if c == CH_U_LOWER => {
                if cc(index + 1) == CH_BRACE_OPEN {
                    let mut close = index + 2;

                    while close < raw.len() && raw[close] as i32 != CH_BRACE_CLOSE {
                        close += 1;
                    }

                    let value = parse_hex(raw, index + 2, close);

                    push_code_point(&mut result, value);
                    index = close + 1;
                } else {
                    let value = parse_hex(raw, index + 1, index + 5);

                    push_code_unit(&mut result, value);
                    index += 5;
                }
            }
            c if c == CH_LF || c == CH_LINE_SEPARATOR || c == CH_PARAGRAPH_SEPARATOR => {
                // A line continuation contributes nothing to the value.
                index += 1;
            }
            c if c == CH_CR => {
                index += if cc(index + 1) == CH_LF { 2 } else { 1 };
            }
            c if (CH_0..=CH_7).contains(&c) => {
                let mut value = 0u32;
                let mut digits = 0;

                while digits < 3 && (CH_0..=CH_7).contains(&cc(index)) {
                    value = value * 8 + (cc(index) - CH_0) as u32;
                    digits += 1;
                    index += 1;
                }

                push_code_unit(&mut result, value);
            }
            c if (CH_0..=CH_9).contains(&c) => {
                result.push(raw[index]);
                index += 1;
            }
            _ => {
                if index < raw.len() {
                    result.push(raw[index]);
                }

                index += 1;
            }
        }
    }

    result
}

fn parse_hex(raw: &[u16], start: usize, end: usize) -> u32 {
    let mut value = 0u32;

    for i in start..end.min(raw.len()) {
        let code = raw[i] as i32;
        let digit = if (CH_0..=CH_9).contains(&code) {
            (code - CH_0) as u32
        } else {
            (((code | 0x20) - CH_A_LOWER) as u32).wrapping_add(10)
        };

        value = value.wrapping_mul(16).wrapping_add(digit);
    }

    value
}

/// The value a number literal type's text spells, for telling two spellings
/// of one number apart from two numbers. The text is a numeric literal token
/// as written — separators, radix prefix, legacy octal and all — or one
/// behind a `-`. Text that is not one literal is `NaN`, equal to nothing.
///
/// The radix forms are accumulated digit by digit, exactly as the
/// TypeScript implementation does, so that a literal too long for a double
/// rounds the same way in both.
pub fn numeric_literal_value(text: &[u16]) -> f64 {
    let mut at = 0;
    let mut negative = false;

    if text.first() == Some(&45) {
        negative = true;
        at = 1;

        while at < text.len() && text[at] <= 32 {
            at += 1;
        }
    }

    // `_` separates digits and means nothing.
    let digits: Vec<u16> = text[at..].iter().copied().filter(|&unit| unit != 95).collect();
    let first = match digits.first() {
        Some(&unit) => unit,
        None => return f64::NAN,
    };

    // A literal starts with a digit or a `.`; anything else is not one.
    if !((48..=57).contains(&first) || first == 46) {
        return f64::NAN;
    }

    let mut radix: u16 = 0;
    let mut from = 0;

    if first == 48 && digits.len() > 1 {
        let second = digits[1] | 32;

        if second == 120 {
            radix = 16;
            from = 2;
        } else if second == 111 {
            radix = 8;
            from = 2;
        } else if second == 98 {
            radix = 2;
            from = 2;
        } else {
            // A leading zero makes a legacy octal literal when every digit
            // after it is one — `010` is eight — and an ordinary decimal
            // otherwise: `08`, `0.5`, `0e1`.
            radix = 8;
            from = 1;

            if digits[1..].iter().any(|unit| !(48..=55).contains(unit)) {
                radix = 0;
            }
        }
    }

    let value = if radix == 0 {
        // The token is ASCII, and `f64`'s parser rounds a decimal the way
        // `Number()` does. It also accepts spellings no token has, which
        // the check on the first character has already ruled out.
        let ascii: String = digits
            .iter()
            .map(|&unit| if unit < 128 { unit as u8 as char } else { '?' })
            .collect();

        ascii.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        // Every radix here is a power of two, so each digit is a run of
        // bits. The leading 61 or more are kept as they are, and whether any
        // bit after them is set goes in the lowest one, which leaves a single
        // rounding, to the nearest double, for the conversion.
        let bits = radix.trailing_zeros();
        let mut mantissa: u64 = 0;
        let mut dropped: i32 = 0;
        let mut rest = false;

        for &unit in &digits[from..] {
            let lower = unit | 32;
            let digit = if (48..=57).contains(&unit) {
                unit - 48
            } else if (97..=102).contains(&lower) {
                lower - 87
            } else {
                return f64::NAN;
            };

            if digit >= radix {
                return f64::NAN;
            }

            if mantissa >> (64 - bits) == 0 {
                mantissa = (mantissa << bits) | u64::from(digit);
            } else {
                dropped = dropped.saturating_add(bits as i32);
                rest |= digit != 0;
            }
        }

        // Past 1024 the result is infinite whatever the exponent.
        (mantissa | u64::from(rest)) as f64 * 2f64.powi(dropped.min(1024))
    };

    if negative {
        -value
    } else {
        value
    }
}

/// A number as the language's `Number::toString` spells it: the shortest
/// digits that read back as the same number, laid out plainly between
/// `1e-7` and `1e21` and with an exponent outside them.
pub fn number_text(value: f64) -> String {
    if value == 0.0 {
        return String::from("0");
    }

    if value.is_infinite() {
        return String::from(if value < 0.0 { "-Infinity" } else { "Infinity" });
    }

    // `{:e}` writes that many digits, as `d.ddde±x`, but where two choices
    // for the last one are equally close it takes the higher, and the
    // language's engines take the even one, as an exact precision does.
    let magnitude = value.abs();
    let shortest = format!("{:e}", magnitude);
    let precision = shortest
        .split_once('e')
        .map_or(0, |(mantissa, _)| mantissa.len().saturating_sub(2));
    let nearest = format!("{:.*e}", precision, magnitude);

    // Beside a power of two the nearest may belong to the next number down.
    let scientific = if nearest.parse() == Ok(magnitude) {
        nearest
    } else {
        shortest
    };
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits: String = mantissa.chars().filter(|&unit| unit != '.').collect();
    let count = digits.len() as i32;

    // Where the decimal point falls, counted in digits from the left.
    let point = exponent.parse::<i32>().unwrap_or(0) + 1;
    let mut text = String::from(if value < 0.0 { "-" } else { "" });

    if count <= point && point <= 21 {
        text.push_str(&digits);
        text.push_str(&"0".repeat((point - count) as usize));
    } else if 0 < point && point <= 21 {
        text.push_str(&digits[..point as usize]);
        text.push('.');
        text.push_str(&digits[point as usize..]);
    } else if -6 < point && point <= 0 {
        text.push_str("0.");
        text.push_str(&"0".repeat((-point) as usize));
        text.push_str(&digits);
    } else {
        text.push_str(&digits[..1]);

        if count > 1 {
            text.push('.');
            text.push_str(&digits[1..]);
        }

        text.push('e');
        text.push(if point > 0 { '+' } else { '-' });
        text.push_str(&(point - 1).abs().to_string());
    }

    text
}
