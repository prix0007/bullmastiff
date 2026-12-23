//! Opens the one-use link `resume serve` prints, like a browser: the link's code is not the session
//! token, so a test trades it for the cookie first.

use std::io::{Read, Write};

/// The session token in the cookie that the link's `code` is traded for.
pub fn open(port: u16, code: &str) -> String {
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    write!(s, "GET /__session?t={code} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").unwrap();
    let mut raw = String::new();
    s.read_to_string(&mut raw).unwrap();
    let token = raw.split("bm_session=").nth(1).and_then(|t| t.split(';').next());
    token.unwrap_or_else(|| panic!("the link sets the session cookie: {raw}")).to_string()
}
