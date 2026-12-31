//! serve 请求写通道与请求循环。
//!
//! 按职责拆分：
//!
//! | 文件 | 职责 |
//! | --- | --- |
//! | `scope.rs` | 请求作用域 / 会话身份 / 跨请求状态（纯数据） |
//! | `transport.rs` | HTTP POST 与问答复执路由 |
//! | `request_loop.rs` | `attach_streaming` + 请求循环 |
//! | `config_option.rs` | `SetConfigOption` 写通道 |

mod config_option;
mod request_loop;
mod scope;
mod transport;

pub(super) use request_loop::attach_streaming;
