//! What language a post is written in, read off its text.
//!
//! Mastodon goes by the language a post is tagged with, which is often only
//! the author's default. This reads the text instead, to tell whether to offer
//! a translation ([`differing_from_tag`]); the translation service still works
//! out for itself what it translates from.
//!
//! Mastodon: none

use std::collections::HashMap;
use std::hash::{BuildHasher, RandomState};
use std::sync::{LazyLock, Mutex};

use whatlang::{Lang, Script};

/// How much of a text is looked at, in characters: enough to be sure of, and
/// little enough to do for every post of a timeline.
const TEXT_LIMIT: usize = 500;
/// How many letters it takes to say that a text is not in the script of the
/// language it is tagged with. A Korean post may well be just "lol".
const SCRIPT_LETTERS: usize = 8;
/// A Hangul syllable, kana or Chinese character says about as much as this
/// many letters of an alphabet, so that Korean with English words in it is
/// Korean.
const CJK_WEIGHT: usize = 5;

/// The language the text of `html` is in, when that is not what `tag` says:
/// a code of [`crate::i18n::languages::SUPPORTED_LOCALES`], or `und` when all that
/// can be told is that it is not `tag`. None when the tag holds, or when there
/// is too little to go by.
///
/// Telling takes most of the time a timeline of short posts takes to render,
/// so what was told of a text is kept ([`Told`]).
pub fn differing_from_tag(html: &str, tag: Option<&str>) -> Option<&'static str> {
    static TOLD: LazyLock<Told> = LazyLock::new(Told::default);
    TOLD.get(html, tag, || tell(html, tag))
}

/// How many answers a generation of [`Told`] holds.
const GENERATION: usize = 16 * 1024;

/// What [`tell`] said of the texts read lately, by a hash of the text and its
/// tag, so that an edit is another entry. It says nothing of who posted a
/// text or where, so the instances of a process share it, as they do the
/// posts that reach several of them. It holds two generations: the older is
/// let go of when the newer is full, and what is still read moves up.
#[derive(Default)]
struct Told {
    hasher: RandomState,
    generations: Mutex<[HashMap<u64, Option<&'static str>>; 2]>,
}

impl Told {
    fn get(
        &self,
        html: &str,
        tag: Option<&str>,
        tell: impl FnOnce() -> Option<&'static str>,
    ) -> Option<&'static str> {
        let key = self.hasher.hash_one((html, tag));
        let kept = self.generations.lock().ok().and_then(|generations| {
            let [newer, older] = &*generations;
            match newer.get(&key) {
                Some(&told) => Some((told, true)),
                None => older.get(&key).map(|&told| (told, false)),
            }
        });
        let told = match kept {
            Some((told, true)) => return told,
            Some((told, false)) => told,
            None => tell(),
        };
        if let Ok(mut generations) = self.generations.lock() {
            if generations[0].len() >= GENERATION {
                let [newer, older] = &mut *generations;
                *older = std::mem::take(newer);
            }
            generations[0].insert(key, told);
        }
        told
    }
}

fn tell(html: &str, tag: Option<&str>) -> Option<&'static str> {
    let text = prose(html);
    let tag = tag.map(primary);
    let detected = detect(&text, tag)?;
    // Norwegian is tagged by its written form as often as not.
    let same = tag == Some(detected) || (detected == "no" && matches!(tag, Some("nb" | "nn")));
    (!same).then_some(detected)
}

/// The language a profile is in: its bio, or its fields when the bio has no
/// words. None when that is hard to tell.
pub fn of_profile(account: &crate::entities::types::Account) -> Option<&'static str> {
    if has_prose(&account.note) {
        return differing_from_tag(&account.note, None);
    }
    let fields: Vec<String> = account
        .fields
        .iter()
        .flat_map(|field| {
            [
                crate::i18n::translation::html_escape(&field.name),
                field.value.clone(),
            ]
        })
        .collect();
    differing_from_tag(&fields.join("<br>"), None)
}

/// Whether `html` has any words, rather than only links, mentions, hashtags
/// and emoji.
pub fn has_prose(html: &str) -> bool {
    prose(html).chars().any(char::is_alphabetic)
}

fn primary(tag: &str) -> &str {
    tag.split(['-', '_']).next().unwrap_or(tag)
}

fn detect(text: &str, tag: Option<&str>) -> Option<&'static str> {
    let (mut hangul, mut kana, mut han, mut other) = (0, 0, 0, 0);
    for c in text.chars().filter(|c| c.is_alphabetic()) {
        match c {
            '\u{1100}'..='\u{11ff}' | '\u{3130}'..='\u{318f}' | '\u{ac00}'..='\u{d7af}' => {
                hangul += 1
            }
            '\u{3040}'..='\u{30ff}' | '\u{31f0}'..='\u{31ff}' | '\u{ff66}'..='\u{ff9f}' => {
                kana += 1
            }
            '\u{3005}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' => han += 1,
            _ => other += 1,
        }
    }
    let cjk = hangul + kana + han;
    if cjk > 0 && cjk * CJK_WEIGHT >= other {
        return if hangul >= kana + han {
            Some("ko")
        } else if kana * CJK_WEIGHT >= han {
            Some("ja")
        } else if kana > 0 || hangul > 0 || tag == Some("ja") {
            // A Japanese headline can do without kana.
            None
        } else {
            Some("zh")
        };
    }

    let guess = whatlang::detect(text)?;
    // Whatlang knows many languages and is unsure of short texts; Whichlang is
    // good at those, but takes a language it does not know for one it does.
    if guess.is_reliable()
        || whichlang::detect_language(text).three_letter_code() == guess.lang().code()
    {
        return Some(code(guess.lang()));
    }
    let tagged = Lang::all().iter().find(|lang| Some(code(**lang)) == tag)?;
    (guess.script() == Script::Latin
        && other >= SCRIPT_LETTERS
        && !Script::Latin.langs().contains(tagged))
    .then_some("und")
}

/// The words of a post: its text without tags, links, mentions, hashtags,
/// code and shortcodes, which are in no language.
fn prose(html: &str) -> String {
    let mut text = String::new();
    let mut rest = html;
    while let Some(start) = rest.find('<') {
        text.push_str(&rest[..start]);
        text.push(' ');
        rest = &rest[start..];
        let name: &str = rest[1..]
            .split(|c: char| !c.is_ascii_alphanumeric())
            .next()
            .unwrap_or("");
        if matches!(name, "a" | "code" | "pre") {
            if let Some(end) = rest.find(&format!("</{name}>")) {
                rest = &rest[end..];
            }
        }
        rest = rest.find('>').map_or("", |end| &rest[end + 1..]);
    }
    text.push_str(rest);

    let text = text
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&quot;", " ")
        .replace("&amp;", " ")
        .replace("&lt;", " ")
        .replace("&gt;", " ");
    let words: Vec<&str> = text
        .split_whitespace()
        .filter(|word| {
            !(word.starts_with(['@', '#'])
                || word.contains("://")
                || (word.len() > 2 && word.starts_with(':') && word.ends_with(':')))
        })
        .collect();
    words.join(" ").chars().take(TEXT_LIMIT).collect()
}

/// The code Mastodon has for a language.
fn code(lang: Lang) -> &'static str {
    match lang {
        Lang::Epo => "eo",
        Lang::Eng => "en",
        Lang::Rus => "ru",
        Lang::Cmn => "zh",
        Lang::Spa => "es",
        Lang::Por => "pt",
        Lang::Ita => "it",
        Lang::Ben => "bn",
        Lang::Fra => "fr",
        Lang::Deu => "de",
        Lang::Ukr => "uk",
        Lang::Kat => "ka",
        Lang::Ara => "ar",
        Lang::Hin => "hi",
        Lang::Jpn => "ja",
        Lang::Heb => "he",
        Lang::Yid => "yi",
        Lang::Pol => "pl",
        Lang::Amh => "am",
        Lang::Jav => "jv",
        Lang::Kor => "ko",
        Lang::Nob => "no",
        Lang::Dan => "da",
        Lang::Swe => "sv",
        Lang::Fin => "fi",
        Lang::Tur => "tr",
        Lang::Nld => "nl",
        Lang::Hun => "hu",
        Lang::Ces => "cs",
        Lang::Ell => "el",
        Lang::Bul => "bg",
        Lang::Bel => "be",
        Lang::Mar => "mr",
        Lang::Kan => "kn",
        Lang::Ron => "ro",
        Lang::Slv => "sl",
        Lang::Hrv => "hr",
        Lang::Srp => "sr",
        Lang::Mkd => "mk",
        Lang::Lit => "lt",
        Lang::Lav => "lv",
        Lang::Est => "et",
        Lang::Tam => "ta",
        Lang::Vie => "vi",
        Lang::Urd => "ur",
        Lang::Tha => "th",
        Lang::Guj => "gu",
        Lang::Uzb => "uz",
        Lang::Pan => "pa",
        Lang::Aze => "az",
        Lang::Ind => "id",
        Lang::Tel => "te",
        Lang::Pes => "fa",
        Lang::Mal => "ml",
        Lang::Ori => "or",
        Lang::Mya => "my",
        Lang::Nep => "ne",
        Lang::Sin => "si",
        Lang::Khm => "km",
        Lang::Tuk => "tk",
        Lang::Aka => "ak",
        Lang::Zul => "zu",
        Lang::Sna => "sn",
        Lang::Afr => "af",
        Lang::Lat => "la",
        Lang::Slk => "sk",
        Lang::Cat => "ca",
        Lang::Tgl => "tl",
        Lang::Hye => "hy",
        Lang::Cym => "cy",
    }
}

#[cfg(test)]
mod tests {
    use crate::i18n::language_detection::*;

    #[test]
    fn a_text_is_told_once_until_it_is_long_unread() {
        let told = Told::default();
        let asked = std::cell::Cell::new(0);
        let ask = |text: &str, tag| {
            told.get(text, tag, || {
                asked.set(asked.get() + 1);
                Some("ko")
            })
        };
        assert_eq!(ask("a", None), Some("ko"));
        assert_eq!(ask("a", None), Some("ko"));
        assert_eq!(asked.get(), 1);
        ask("a", Some("en"));
        assert_eq!(asked.get(), 2, "another tag is another question");
        for n in 0..GENERATION {
            ask(&format!("text {n}"), None);
        }
        let before = asked.get();
        ask("a", None);
        assert_eq!(asked.get(), before, "kept in the older generation");
        for n in 0..3 * GENERATION {
            ask(&format!("other {n}"), None);
        }
        let before = asked.get();
        ask("a", None);
        assert_eq!(asked.get(), before + 1, "and let go of at last");
    }

    #[test]
    fn a_wrong_tag_is_noticed() {
        for (text, tag, detected) in [
            ("안녕하세요", "en", "ko"),
            (
                "오늘 Rust 1.90 release 나왔다 대박 performance improvement",
                "en",
                "ko",
            ),
            ("今日は天気がいいですね", "en", "ja"),
            ("今天天气很好，我们去公园吧", "en", "zh"),
            ("I love this song so much", "ko", "en"),
            ("Dzień dobry wszystkim", "en", "pl"),
            ("Сьогодні гарна погода у Києві, ходімо гуляти", "ru", "uk"),
            // Too short to name, but not Korean.
            ("good evening", "ko", "und"),
        ] {
            assert_eq!(
                differing_from_tag(&format!("<p>{text}</p>"), Some(tag)),
                Some(detected),
                "{text}"
            );
        }
        assert_eq!(differing_from_tag("<p>안녕하세요</p>", None), Some("ko"));
    }

    #[test]
    fn a_tag_that_holds_is_left_alone() {
        for (text, tag) in [
            ("안녕하세요", "ko"),
            ("新年快樂大家好", "zh-TW"),
            ("東京都知事選挙", "ja"),
            ("I love this song so much", "en-GB"),
            // Too little to go by.
            ("lol", "ko"),
            ("good evening", "en"),
            ("🎉 123", "ko"),
            ("", "ko"),
        ] {
            assert_eq!(
                differing_from_tag(&format!("<p>{text}</p>"), Some(tag)),
                None,
                "{text}"
            );
        }
    }

    #[test]
    fn links_mentions_and_shortcodes_are_not_prose() {
        assert_eq!(
            prose(
                "<p><span class=\"h-card\"><a href=\"https://a.example/@bob\">@<span>bob</span></a></span> \
                 don&#39;t :blob: #tag<br>https://b.example/x <code>let x</code> go</p>"
            ),
            "don't go"
        );
    }

    #[test]
    fn every_code_is_one_mastodon_has() {
        for lang in Lang::all() {
            assert!(
                crate::i18n::languages::valid_locale(Some(code(*lang))),
                "{}",
                code(*lang)
            );
        }
    }
}
