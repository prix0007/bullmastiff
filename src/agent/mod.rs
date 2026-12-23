//! The agent interface: `resume mcp`, a Model Context Protocol server over stdio, so Claude Code
//! or Claude Desktop can search, rank, tailor, list applications and draft cover letters.
//!
//! - [`mcp`]: the protocol (JSON-RPC 2.0, one message per line; `initialize`, `ping`,
//!   `tools/list`, `tools/call`, progress and cancellation). Stdout carries protocol messages only.
//! - [`tools`]: the five tools. Each calls the same library functions as the HUD, so the same
//!   fact guard and the same DRAFT rule apply. Nothing that sends, approves, edits the profile or
//!   deletes is exposed.

pub mod mcp;
pub mod tools;

pub use mcp::serve;
pub use tools::{ToolConfig, Tools};
