//! Pick the most relevant content for a job and render it as LaTeX / ATS plain text.

use crate::keywords::{JdAnalysis, Lexicon};
use crate::core::pdf_check::{Kind, Printed};
use crate::latex::{escape, plain, render};
use crate::profile::Profile;
use std::collections::HashSet;

pub struct Ctx<'a> {
    pub profile: &'a Profile,
    pub lex: &'a Lexicon,
    pub jd: &'a JdAnalysis,
}

#[derive(Clone, Debug)]
pub struct Selection {
    pub headline: String,
    pub summary: usize,
    /// Per role: chosen bullet indices, most relevant first.
    pub bullets: Vec<Vec<usize>>,
    /// Chosen project indices, in profile order.
    pub projects: Vec<usize>,
    /// Max skills per category that do NOT match the JD (JD matches are always shown).
    pub skill_extra: usize,
    /// Max non-matching items on each role's Tech line.
    pub tech_extra: usize,
    /// What prints (add-resume-build-options): the sections and the links left off.
    pub show: Show,
}

/// The sections a build prints and the profile links it leaves off (build options).
#[derive(Clone, Debug, Default)]
pub struct Show {
    pub sections: crate::build_options::Sections,
    pub hidden_links: Vec<String>,
}

const SKILL_EXTRA_START: usize = 6;
const SKILL_EXTRA_FLOOR: usize = 2;
const TECH_EXTRA_START: usize = 4;

impl<'a> Ctx<'a> {
    fn bullet_text(&self, role: usize, b: usize) -> String {
        let bl = &self.profile.experience[role].bullets[b];
        format!("{} {}", plain(&bl.text), bl.tags.join(" "))
    }

    fn project_text(&self, p: usize) -> String {
        let pr = &self.profile.projects[p];
        format!("{} {} {} {}", pr.name, pr.stack, pr.tags.join(" "), plain(&pr.bullets.join(" ")))
    }

    /// Mirror the JD's spelling of a skill when it differs ("ReactJS" -> "React (ReactJS)").
    fn skill_label(&self, item: &str) -> String {
        let base = item.split('(').next().unwrap_or(item).trim();
        if let Some(t) = self.lex.term_for_exact(base) {
            if let Some(surface) = self.jd.surface_for(t) {
                let already = item.to_lowercase().contains(&surface.to_lowercase());
                if !already && surface.chars().any(|c| c.is_alphabetic()) {
                    return format!("{item} ({surface})");
                }
            }
        }
        item.to_string()
    }

    fn item_matches_jd(&self, item: &str) -> bool {
        let text = item.to_string();
        self.jd.terms.iter().any(|jt| crate::keywords::term_in(&text, &self.lex.terms[jt.term]))
    }

    /// Skills grouped by category, JD-matching items first, categories ordered by relevance.
    pub fn skill_lines(&self, extra: usize) -> Vec<(String, Vec<String>)> {
        let mut groups: Vec<(f64, usize, String, Vec<String>)> = self
            .profile
            .skills
            .iter()
            .enumerate()
            .map(|(gi, g)| {
                let mut items: Vec<(bool, usize, String)> = g
                    .items
                    .iter()
                    .enumerate()
                    .map(|(i, it)| (self.item_matches_jd(it), i, self.skill_label(it)))
                    .collect();
                items.sort_by_key(|(m, i, _)| (!*m, *i));
                let hits = items.iter().filter(|x| x.0).count();
                let keep = hits + extra;
                (hits as f64, gi, g.category.clone(), items.into_iter().take(keep).map(|x| x.2).collect())
            })
            .collect();
        // Keep the original order for the top two (languages/frontend read best first), then by hits.
        groups.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap().then(a.1.cmp(&b.1)));
        groups.into_iter().map(|g| (g.2, g.3)).collect()
    }

    fn tech_line(&self, role: usize, extra: usize) -> Vec<String> {
        let r = &self.profile.experience[role];
        let mut v: Vec<(bool, usize, String)> = r
            .tech
            .iter()
            .enumerate()
            .map(|(i, t)| (self.item_matches_jd(t), i, t.clone()))
            .collect();
        v.sort_by_key(|(m, i, _)| (!*m, *i));
        let keep = v.iter().filter(|x| x.0).count() + extra;
        v.into_iter().take(keep).map(|x| x.2).collect()
    }

    /// Headlines, most relevant first (ties keep profile order).
    pub fn ranked_headlines(&self) -> Vec<String> {
        let mut v: Vec<(usize, f64)> =
            self.profile.headlines.iter().enumerate().map(|(i, h)| (i, self.jd.relevance(h, self.lex))).collect();
        v.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap().then(a.0.cmp(&b.0)));
        v.into_iter().map(|(i, _)| self.profile.headlines[i].clone()).collect()
    }

    /// Summary indices, most relevant first (ties keep profile order).
    pub fn ranked_summaries(&self) -> Vec<usize> {
        let p = self.profile;
        let mut v: Vec<(usize, f64)> =
            (0..p.summaries.len()).map(|i| (i, self.jd.relevance(&plain(&p.summaries[i].text), self.lex))).collect();
        v.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap().then(a.0.cmp(&b.0)));
        v.into_iter().map(|(i, _)| i).collect()
    }

    pub fn initial(&self, headline_override: Option<&str>) -> Selection {
        self.initial_with(headline_override, None)
    }

    /// Like `initial`, with an explicit summary choice (None = most relevant).
    pub fn initial_with(&self, headline_override: Option<&str>, summary: Option<usize>) -> Selection {
        let p = self.profile;
        let headline = headline_override.map(str::to_string).unwrap_or_else(|| {
            best_by(&p.headlines, |h| self.jd.relevance(h, self.lex)).clone()
        });
        let summary = summary.filter(|&s| s < p.summaries.len()).unwrap_or_else(|| {
            (0..p.summaries.len())
                .max_by(|&a, &b| {
                    let sa = self.jd.relevance(&plain(&p.summaries[a].text), self.lex);
                    let sb = self.jd.relevance(&plain(&p.summaries[b].text), self.lex);
                    sa.partial_cmp(&sb).unwrap().then(b.cmp(&a))
                })
                .unwrap_or(0)
        });

        // Terms already covered by headline + summary + skills.
        let mut covered: HashSet<usize> = HashSet::new();
        let mut base = format!("{headline}\n{}\n", p.summaries.get(summary).map(|s| plain(&s.text)).unwrap_or_default());
        for g in &p.skills {
            base.push_str(&g.items.join(", "));
            base.push('\n');
        }
        covered.extend(self.jd.covered(&base, self.lex));

        let mut bullets = vec![];
        if std::env::var_os("RESUME_DEBUG").is_some() {
            for (ri, role) in p.experience.iter().enumerate() {
                for (b, bl) in role.bullets.iter().enumerate() {
                    let t = self.bullet_text(ri, b);
                    let hits: Vec<&str> = self.jd.covered(&t, self.lex).iter().map(|&i| self.lex.terms[i].canonical.as_str()).collect();
                    eprintln!("{:6.2}  [{}] {}  <- {}", self.jd.relevance(&t, self.lex), role.title, truncate(&plain(&bl.text), 50), hits.join(", "));
                }
            }
        }
        for (ri, role) in p.experience.iter().enumerate() {
            let mut chosen: Vec<usize> =
                (0..role.bullets.len()).filter(|&b| role.bullets[b].pin && !role.bullets[b].hidden).collect();
            for &b in &chosen {
                covered.extend(self.jd.covered(&self.bullet_text(ri, b), self.lex));
            }
            // Greedy: relevance plus a bonus for JD keywords nothing else covers yet.
            while chosen.len() < role.max_bullets.max(chosen.len()) {
                let best = (0..role.bullets.len())
                    .filter(|b| !chosen.contains(b) && !role.bullets[*b].hidden)
                    .map(|b| {
                        let t = self.bullet_text(ri, b);
                        let printed = plain(&role.bullets[b].text);
                        let new: HashSet<usize> =
                            self.jd.covered(&printed, self.lex).difference(&covered).copied().collect();
                        (b, self.jd.relevance(&t, self.lex) + role.bullets[b].boost + 2.0 * self.jd.weight_of(&new))
                    })
                    .max_by(|a, b| a.1.partial_cmp(&b.1).unwrap().then(b.0.cmp(&a.0)));
                match best {
                    Some((b, _)) => {
                        covered.extend(self.jd.covered(&plain(&role.bullets[b].text), self.lex));
                        chosen.push(b);
                    }
                    None => break,
                }
            }
            // Pinned first, then by relevance.
            let pinned: Vec<usize> = chosen.iter().copied().filter(|&b| role.bullets[b].pin).collect();
            let mut rest: Vec<usize> = chosen.iter().copied().filter(|&b| !role.bullets[b].pin).collect();
            rest.sort_by(|&a, &b| {
                let sa = self.jd.relevance(&self.bullet_text(ri, a), self.lex);
                let sb = self.jd.relevance(&self.bullet_text(ri, b), self.lex);
                sb.partial_cmp(&sa).unwrap().then(a.cmp(&b))
            });
            bullets.push(pinned.into_iter().chain(rest).collect());
        }

        let mut projects: Vec<usize> = (0..p.projects.len()).collect();
        projects.sort_by(|&a, &b| {
            let sa = self.jd.relevance(&self.project_text(a), self.lex);
            let sb = self.jd.relevance(&self.project_text(b), self.lex);
            sb.partial_cmp(&sa).unwrap().then(a.cmp(&b))
        });
        projects.truncate(p.layout.max_projects);
        projects.sort();

        Selection { headline, summary, bullets, projects, skill_extra: SKILL_EXTRA_START, tech_extra: TECH_EXTRA_START, show: Show::default() }
    }

    /// Apply build options to a selection: the sections that print and the links left off. A
    /// section turned off holds nothing (Experience: no roles; Projects: none).
    pub fn apply_options(&self, sel: &mut Selection, o: &crate::build_options::BuildOptions) {
        sel.show = Show { sections: o.sections(), hidden_links: o.hidden_links.clone().unwrap_or_default() };
        if !sel.show.sections.experience {
            sel.bullets.clear();
        }
        if !sel.show.sections.projects {
            sel.projects.clear();
        }
    }

    /// The skill lines this selection prints (none with Skills off).
    pub fn skills_of(&self, sel: &Selection) -> Vec<(String, Vec<String>)> {
        if sel.show.sections.skills {
            self.skill_lines(sel.skill_extra)
        } else {
            vec![]
        }
    }

    /// The summary this selection prints (none with Summary off).
    fn summary_of<'s>(&'s self, sel: &Selection) -> Option<&'s str> {
        // None with Summary off, or with no summary in the profile (the section is left out).
        self.profile.summaries.get(sel.summary).filter(|_| sel.show.sections.summary).map(|s| s.text.as_str())
    }

    /// Remove the least valuable item (bullet or project). Returns a description, or None
    /// if nothing more can be dropped.
    pub fn shrink(&self, sel: &mut Selection) -> Option<String> {
        let current = self.jd.covered(&self.plain_text(sel), self.lex);
        let mut best: Option<(f64, Drop)> = None;
        let mut consider = |cost: f64, d: Drop| {
            if best.as_ref().is_none_or(|(c, _)| cost < *c) {
                best = Some((cost, d));
            }
        };
        for (ri, chosen) in sel.bullets.iter().enumerate() {
            let min_keep = if ri == 0 { 3 } else { 1 };
            if chosen.len() <= min_keep {
                continue;
            }
            for (pos, &b) in chosen.iter().enumerate() {
                if self.profile.experience[ri].bullets[b].pin {
                    continue;
                }
                let mut trial = sel.clone();
                trial.bullets[ri].remove(pos);
                let lost: HashSet<usize> = current
                    .difference(&self.jd.covered(&self.plain_text(&trial), self.lex))
                    .copied()
                    .collect();
                let cost = self.jd.relevance(&self.bullet_text(ri, b), self.lex)
                    + self.profile.experience[ri].bullets[b].boost
                    + 5.0 * self.jd.weight_of(&lost)
                    // Older roles are cheaper to trim than the current one.
                    + if ri == 0 { 1.0 } else { 0.0 };
                consider(cost, Drop::Bullet(ri, pos));
            }
        }
        if sel.tech_extra > 0 {
            consider(0.5, Drop::Tech);
        }
        if sel.show.sections.skills && sel.skill_extra > SKILL_EXTRA_FLOOR {
            consider(1.0, Drop::Skills);
        }
        if sel.projects.len() > 1 {
            for (pos, &pi) in sel.projects.iter().enumerate() {
                let mut trial = sel.clone();
                trial.projects.remove(pos);
                let lost: HashSet<usize> = current
                    .difference(&self.jd.covered(&self.plain_text(&trial), self.lex))
                    .copied()
                    .collect();
                let cost = self.jd.relevance(&self.project_text(pi), self.lex)
                    + 5.0 * self.jd.weight_of(&lost);
                consider(cost, Drop::Project(pos));
            }
        }
        let (_, d) = best?;
        Some(match d {
            Drop::Bullet(ri, pos) => {
                let b = sel.bullets[ri].remove(pos);
                let t = plain(&self.profile.experience[ri].bullets[b].text);
                format!("bullet ({}): {}", self.profile.experience[ri].title, truncate(&t, 70))
            }
            Drop::Tech => {
                sel.tech_extra = sel.tech_extra.saturating_sub(2);
                format!("non-matching Tech items (now {} extra per role)", sel.tech_extra)
            }
            Drop::Skills => {
                sel.skill_extra -= 2;
                format!("non-matching skills (now {} extra per category)", sel.skill_extra)
            }
            Drop::Project(pos) => {
                let pi = sel.projects.remove(pos);
                format!("project: {}", self.profile.projects[pi].name)
            }
        })
    }

    /// The text an ATS extracts from the rendered resume.
    pub fn plain_text(&self, sel: &Selection) -> String {
        let p = self.profile;
        let mut s = format!("{}\n{}\n", p.basics.name, sel.headline);
        if let Some(summary) = self.summary_of(sel) {
            s.push_str(&plain(summary));
            s.push('\n');
        }
        for (cat, items) in self.skills_of(sel) {
            s.push_str(&format!("{cat}: {}\n", items.join(", ")));
        }
        for (ri, chosen) in sel.bullets.iter().enumerate() {
            let r = &p.experience[ri];
            s.push_str(&format!("{} {} {} {}\n", r.title, r.dates, r.company, r.location));
            for &b in chosen {
                s.push_str(&plain(&r.bullets[b].text));
                s.push('\n');
            }
            if !r.tech.is_empty() {
                s.push_str(&format!("Tech: {}\n", self.tech_line(ri, sel.tech_extra).join(", ")));
            }
        }
        for &pi in &sel.projects {
            let pr = &p.projects[pi];
            s.push_str(&format!("{} | {} {}\n", pr.name, pr.stack, pr.dates));
            for b in &pr.bullets {
                s.push_str(&plain(b));
                s.push('\n');
            }
        }
        for e in p.education.iter().filter(|_| sel.show.sections.education) {
            s.push_str(&format!("{} {} {} {}\n", e.school, e.location, e.degree, e.dates));
            for b in &e.bullets {
                s.push_str(&plain(b));
                s.push('\n');
            }
        }
        if let Some(c) = p.certifications.as_ref().filter(|_| sel.show.sections.certifications) {
            s.push_str(&plain(c));
            s.push('\n');
        }
        s
    }

    /// Everything [`Ctx::latex`] prints, piece by piece and in its order, for `pdf_check`. It must
    /// follow `latex`: what prints there is listed here, under the same conditions.
    pub fn printed(&self, sel: &Selection) -> Vec<Printed> {
        let p = self.profile;
        let b = &p.basics;
        let mut out: Vec<Printed> = vec![];
        // `text` is what prints: markup is already stripped where the renderer reads it.
        let mut add = |kind: Kind, label: String, text: &str| out.push(Printed { kind, label, text: text.to_string() });

        add(Kind::Contact, "your name".into(), &b.name);
        add(Kind::Body, "the headline".into(), &sel.headline);
        add(Kind::Contact, "your phone number".into(), &b.phone);
        add(Kind::Contact, "your email".into(), &b.email);
        for l in b.links.iter().filter(|l| !sel.show.hidden_links.iter().any(|h| h.trim() == l.label.trim())) {
            add(Kind::Body, format!("link: {}", l.label), &l.label);
        }
        add(Kind::Body, "the summary".into(), &plain(self.summary_of(sel).unwrap_or_default()));
        for (cat, items) in self.skills_of(sel).into_iter().filter(|(_, items)| !items.is_empty()) {
            add(Kind::Body, format!("skills: {cat}"), &format!("{cat}: {}", items.join(", ")));
        }
        for (ri, chosen) in sel.bullets.iter().enumerate() {
            let r = &p.experience[ri];
            let at = format!("{}, {}", r.title, r.company);
            add(Kind::Body, format!("job title: {at}"), &r.title);
            add(Kind::Detail, format!("dates of {at}"), &r.dates);
            add(Kind::Detail, format!("company of {at}"), &r.company);
            add(Kind::Detail, format!("location of {at}"), &r.location);
            for &bi in chosen {
                let t = plain(&r.bullets[bi].text);
                add(Kind::Body, format!("bullet ({at}): {}", truncate(&t, 70)), &t);
            }
            let tech = if r.tech.is_empty() { vec![] } else { self.tech_line(ri, sel.tech_extra) };
            if !tech.is_empty() {
                add(Kind::Body, format!("tech line of {at}"), &format!("Tech: {}", tech.join(", ")));
            }
        }
        for &pi in &sel.projects {
            let pr = &p.projects[pi];
            let heading = if pr.stack.trim().is_empty() { pr.name.clone() } else { format!("{} | {}", pr.name, pr.stack) };
            add(Kind::Body, format!("project: {}", pr.name), &heading);
            add(Kind::Detail, format!("dates of {}", pr.name), &pr.dates);
            for bl in &pr.bullets {
                let t = plain(bl);
                add(Kind::Body, format!("bullet ({}): {}", pr.name, truncate(&t, 70)), &t);
            }
        }
        for e in p.education.iter().filter(|_| sel.show.sections.education) {
            add(Kind::Body, format!("school: {}", e.school), &e.school);
            add(Kind::Detail, format!("location of {}", e.school), &e.location);
            add(Kind::Detail, format!("degree at {}", e.school), &e.degree);
            add(Kind::Detail, format!("dates of {}", e.school), &e.dates);
            for bl in &e.bullets {
                let t = plain(bl);
                add(Kind::Body, format!("bullet ({}): {}", e.school, truncate(&t, 70)), &t);
            }
        }
        if let Some(c) = p.certifications.as_deref().filter(|_| sel.show.sections.certifications) {
            add(Kind::Body, "certifications".into(), &plain(c));
        }
        out
    }

    pub fn latex(&self, sel: &Selection, preamble: &str, job: &str, keywords: &[String]) -> String {
        let p = self.profile;
        let b = &p.basics;
        let pre = preamble
            .replace("@@PDF_TITLE@@", &escape(&format!("{} - {} Resume", b.name, job)))
            .replace("@@PDF_AUTHOR@@", &escape(&b.name))
            .replace("@@PDF_KEYWORDS@@", &escape(&keywords.join(", ")));

        let mut t = String::new();
        t.push_str(&pre);
        t.push_str("\n\\begin{document}\n\n%----------HEADING----------\n\\begin{center}\n");
        t.push_str(&format!("    \\textbf{{\\Huge \\scshape {}}} \\\\ \\vspace{{1pt}}\n", escape(&b.name)));
        t.push_str(&format!("    \\small {} \\\\ \\vspace{{1pt}}\n", escape(&sel.headline)));
        let mut contact: Vec<String> = vec![];
        if !b.phone.trim().is_empty() {
            contact.push(escape(&b.phone));
        }
        if !b.email.trim().is_empty() {
            contact.push(format!("\\href{{mailto:{0}}}{{\\underline{{{0}}}}}", escape(&b.email)));
        }
        for l in b.links.iter().filter(|l| !sel.show.hidden_links.iter().any(|h| h.trim() == l.label.trim())) {
            // Only web and email links become \href (D8); another scheme prints as its label, and the
            // build warns (engine::profile_warnings).
            match crate::latex::safe_href(&l.url) {
                Some(href) => contact.push(format!("\\href{{{href}}}{{\\underline{{{}}}}}", escape(&l.label))),
                None => contact.push(escape(&l.label)),
            }
        }
        if contact.is_empty() {
            t.push_str("\\end{center}\n\n");
        } else {
            t.push_str(&format!("    \\small {}\n\\end{{center}}\n\n", contact.join(" $|$\n    ")));
        }

        // Every list below is printed only when it has an item: an empty itemize halts XeTeX
        // ("Something's wrong--perhaps a missing \item"), and a fresh profile can lack any section.
        let summary = self.summary_of(sel).unwrap_or_default();
        if !summary.trim().is_empty() {
            t.push_str("%-----------SUMMARY-----------\n\\section{Summary}\n\\begin{itemize}[leftmargin=0.15in, label={}]\n");
            t.push_str(&format!("\\small{{\\item{{{}}}}}\n\\end{{itemize}}\n\n", render(summary)));
        }

        let lines: Vec<String> = self
            .skills_of(sel)
            .into_iter()
            .filter(|(_, items)| !items.is_empty())
            .map(|(cat, items)| {
                let items: Vec<String> = items.iter().map(|i| escape(i)).collect();
                format!("     \\textbf{{{}}}{{: {}}}", escape(&cat), items.join(", "))
            })
            .collect();
        if !lines.is_empty() {
            t.push_str("%-----------TECHNICAL SKILLS-----------\n\\section{Technical Skills}\n \\begin{itemize}[leftmargin=0.15in, label={}]\n    \\small{\\item{\n");
            t.push_str(&lines.join(" \\\\\n"));
            t.push_str("\n    }}\n \\end{itemize}\n\n");
        }

        if !sel.bullets.is_empty() {
            t.push_str("%-----------EXPERIENCE-----------\n\\section{Experience}\n  \\resumeSubHeadingListStart\n");
            for (ri, chosen) in sel.bullets.iter().enumerate() {
                let r = &p.experience[ri];
                t.push_str(&format!(
                    "    \\resumeSubheading\n      {{{}}}{{{}}}\n      {{{}}}{{{}}}\n",
                    escape(&r.title), escape(&r.dates), escape(&r.company), escape(&r.location)
                ));
                let tech: Vec<String> = if r.tech.is_empty() {
                    vec![]
                } else {
                    self.tech_line(ri, sel.tech_extra).iter().map(|x| escape(x)).collect()
                };
                if chosen.is_empty() && tech.is_empty() {
                    t.push('\n');
                    continue;
                }
                t.push_str("      \\resumeItemListStart\n");
                for &bi in chosen {
                    t.push_str(&format!("        \\resumeItem{{{}}}\n", render(&r.bullets[bi].text)));
                }
                if !r.tech.is_empty() {
                    t.push_str(&format!("        \\resumeItem{{\\textbf{{Tech:}} {}}}\n", tech.join(", ")));
                }
                t.push_str("      \\resumeItemListEnd\n\n");
            }
            t.push_str("  \\resumeSubHeadingListEnd\n\n");
        }

        if !sel.projects.is_empty() {
            t.push_str("%-----------PROJECTS-----------\n\\section{Projects}\n    \\resumeSubHeadingListStart\n");
            for &pi in &sel.projects {
                let pr = &p.projects[pi];
                // A project added without a stack prints its name alone (profile-entry-add-delete).
                let stack = if pr.stack.trim().is_empty() { String::new() } else { format!(" $|$ \\emph{{{}}}", escape(&pr.stack)) };
                t.push_str(&format!("      \\resumeProjectHeading\n          {{\\textbf{{{}}}{stack}}}{{{}}}\n", escape(&pr.name), escape(&pr.dates)));
                if !pr.bullets.is_empty() {
                    t.push_str("          \\resumeItemListStart\n");
                    for bl in &pr.bullets {
                        t.push_str(&format!("            \\resumeItem{{{}}}\n", render(bl)));
                    }
                    t.push_str("          \\resumeItemListEnd\n");
                }
            }
            t.push_str("    \\resumeSubHeadingListEnd\n\n");
        }

        if !p.education.is_empty() && sel.show.sections.education {
            t.push_str("%-----------EDUCATION-----------\n\\section{Education}\n  \\resumeSubHeadingListStart\n");
            for e in &p.education {
                t.push_str(&format!(
                    "    \\resumeSubheading\n      {{{}}}{{{}}}\n      {{{}}}{{{}}}\n",
                    escape(&e.school), escape(&e.location), escape(&e.degree), escape(&e.dates)
                ));
                if !e.bullets.is_empty() {
                    t.push_str("          \\resumeItemListStart\n");
                    for bl in &e.bullets {
                        t.push_str(&format!("            \\resumeItem{{{}}}\n", render(bl)));
                    }
                    t.push_str("          \\resumeItemListEnd\n");
                }
            }
            t.push_str("  \\resumeSubHeadingListEnd\n\n");
        }

        if let Some(c) = p.certifications.as_deref().filter(|c| !c.trim().is_empty() && sel.show.sections.certifications) {
            t.push_str("%-----------CERTIFICATIONS-----------\n\\section{Certifications}\n\\begin{itemize}[leftmargin=0.15in, label={}]\n");
            t.push_str(&format!("\\small{{\\item{{{}}}}}\n\\end{{itemize}}\n\n", render(c)));
        }
        t.push_str("\\end{document}\n");
        t
    }
}

enum Drop {
    Tech,
    Skills,
    Bullet(usize, usize),
    Project(usize),
}

fn best_by<T>(v: &[T], f: impl Fn(&T) -> f64) -> &T {
    let mut best = &v[0];
    let mut bs = f(best);
    for x in &v[1..] {
        let s = f(x);
        if s > bs {
            best = x;
            bs = s;
        }
    }
    best
}

fn truncate(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}...", s.chars().take(n).collect::<String>())
    }
}

/// The printed resume split by section, for evidence scoring.
pub struct Sections {
    pub headline: String,
    pub summary: String,
    /// (role title, bullet text) for selected experience bullets.
    pub bullets: Vec<(String, String)>,
    /// (project name, stack + bullets).
    pub projects: Vec<(String, String)>,
    /// (role title, tech line).
    pub tech: Vec<(String, String)>,
    pub skills: String,
}

impl<'a> Ctx<'a> {
    pub fn sections(&self, sel: &Selection) -> Sections {
        let p = self.profile;
        let mut bullets = vec![];
        let mut tech = vec![];
        for (ri, chosen) in sel.bullets.iter().enumerate() {
            let r = &p.experience[ri];
            for &b in chosen {
                bullets.push((r.title.clone(), plain(&r.bullets[b].text)));
            }
            if !r.tech.is_empty() {
                tech.push((r.title.clone(), self.tech_line(ri, sel.tech_extra).join(", ")));
            }
        }
        let projects = sel
            .projects
            .iter()
            .map(|&pi| {
                let pr = &p.projects[pi];
                (pr.name.clone(), format!("{} {}", pr.stack, plain(&pr.bullets.join(" "))))
            })
            .collect();
        let skills = self
            .skills_of(sel)
            .into_iter()
            .map(|(c, items)| format!("{c}: {}", items.join(", ")))
            .collect::<Vec<_>>()
            .join("\n");
        Sections {
            headline: sel.headline.clone(),
            summary: self.summary_of(sel).map(plain).unwrap_or_default(),
            bullets,
            projects,
            tech,
            skills,
        }
    }
}

impl<'a> Ctx<'a> {
    /// Re-eval move: bring in an unselected experience bullet that *demonstrates* one of `terms`
    /// (lexicon indices, most important first), replacing the least relevant non-pinned bullet in
    /// that role only if no JD keyword disappears from the resume. Returns what changed.
    pub fn promote_evidence(&self, sel: &mut Selection, terms: &[usize]) -> Option<(usize, String)> {
        if sel.bullets.len() != self.profile.experience.len() {
            return None; // Experience is off: there is no bullet to bring in.
        }
        let current = self.jd.covered(&self.plain_text(sel), self.lex);
        for &t in terms {
            let term = &self.lex.terms[t];
            // Best unselected bullet anywhere that mentions the term in printed text.
            let mut cands: Vec<(usize, usize, f64)> = vec![];
            for (ri, role) in self.profile.experience.iter().enumerate() {
                for (b, bl) in role.bullets.iter().enumerate() {
                    if !bl.hidden && !sel.bullets[ri].contains(&b) && crate::keywords::term_in(&plain(&bl.text), term) {
                        cands.push((ri, b, self.jd.relevance(&self.bullet_text(ri, b), self.lex) + bl.boost));
                    }
                }
            }
            cands.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap().then(a.0.cmp(&b.0)).then(a.1.cmp(&b.1)));
            for (ri, b, _) in cands {
                let role = &self.profile.experience[ri];
                let text = truncate(&plain(&role.bullets[b].text), 60);
                if sel.bullets[ri].len() < role.max_bullets {
                    sel.bullets[ri].push(b);
                    return Some((t, format!("{} via added bullet \"{text}\"", term.canonical)));
                }
                // Swap out the least relevant non-pinned bullet whose removal loses nothing.
                let mut victims: Vec<(usize, f64)> = sel.bullets[ri]
                    .iter()
                    .enumerate()
                    .filter(|(_, &x)| !role.bullets[x].pin)
                    .map(|(pos, &x)| (pos, self.jd.relevance(&self.bullet_text(ri, x), self.lex) + role.bullets[x].boost))
                    .collect();
                victims.sort_by(|a, b| a.1.partial_cmp(&b.1).unwrap().then(a.0.cmp(&b.0)));
                for (pos, _) in victims {
                    let mut trial = sel.clone();
                    trial.bullets[ri][pos] = b;
                    if self.jd.covered(&self.plain_text(&trial), self.lex).is_superset(&current) {
                        *sel = trial;
                        return Some((t, format!("{} via swapped-in bullet \"{text}\"", term.canonical)));
                    }
                }
            }
        }
        None
    }
}

/// One addressable line of the rendered resume (for click-to-edit).
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
pub struct DocLine {
    /// Profile id (summary/0, skillgroup/2, exp/0/b/3, proj/1/b/0).
    pub id: String,
    /// "Summary", "Skills: Frontend", "Senior Data Analyst · Northwind Analytics", "Tidepool (project)".
    pub section: String,
    /// Text as printed (plain).
    pub text: String,
    /// Editable source (markup kept; full skill list for skill groups).
    pub raw: String,
    #[serde(default)]
    pub overridden: bool,
}

impl<'a> Ctx<'a> {
    pub fn doc_lines(&self, sel: &Selection) -> Vec<DocLine> {
        let p = self.profile;
        let mut out = vec![];
        if let Some(s) = p.summaries.get(sel.summary).filter(|_| sel.show.sections.summary) {
            out.push(DocLine { id: format!("summary/{}", sel.summary), section: "Summary".into(), text: plain(&s.text), raw: s.text.clone(), overridden: false });
        }
        for (cat, items) in self.skills_of(sel) {
            if let Some(g) = p.skills.iter().position(|s| s.category == cat) {
                out.push(DocLine {
                    id: format!("skillgroup/{g}"),
                    section: format!("Skills: {cat}"),
                    text: items.join(", "),
                    raw: p.skills[g].items.join(", "),
                    overridden: false,
                });
            }
        }
        for (ri, chosen) in sel.bullets.iter().enumerate() {
            let r = &p.experience[ri];
            for &b in chosen {
                out.push(DocLine {
                    id: format!("exp/{ri}/b/{b}"),
                    section: format!("{} · {}", r.title, r.company),
                    text: plain(&r.bullets[b].text),
                    raw: r.bullets[b].text.clone(),
                    overridden: false,
                });
            }
        }
        for &pi in &sel.projects {
            let pr = &p.projects[pi];
            for (j, b) in pr.bullets.iter().enumerate() {
                out.push(DocLine {
                    id: format!("proj/{pi}/b/{j}"),
                    section: format!("{} (project)", pr.name),
                    text: plain(b),
                    raw: b.clone(),
                    overridden: false,
                });
            }
        }
        out
    }
}
