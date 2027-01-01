//! Domain errors, and the one place that turns them into a response. The codes
//! and wording are the Go server's, because clients branch on the codes and
//! show the messages.

use axum::{
    Json,
    http::StatusCode,
    response::{IntoResponse, Response},
};
use serde_json::json;

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug)]
pub enum Error {
    NotFound,
    Forbidden,
    AdminOnly,
    SignIn,
    SignInAgain,
    DevicePending,
    MustChangePassword,
    SessionInvalid,
    Disabled,
    Credentials,
    TotpInvalid,
    InviteInvalid,
    PhotoIndexInvalid,
    BadJson,
    RateLimited,
    NotPorted,
    /// A sentence already written for a person, answered as a 500 as the Go
    /// server does for errors it has no case for.
    Said(&'static str),
    Internal(String),
}

impl Error {
    pub fn internal(m: impl Into<String>) -> Self {
        Self::Internal(m.into())
    }
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        Self::Internal(format!("database: {e}"))
    }
}

pub fn envelope(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(json!({ "error": { "code": code, "message": message } }))).into_response()
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        use StatusCode as S;
        let (status, code, message) = match self {
            Self::NotFound => (S::NOT_FOUND, "not_found", "Mục này không tồn tại hoặc đã bị xóa"),
            Self::Forbidden => (S::FORBIDDEN, "forbidden", "Bạn không có quyền thực hiện thao tác này"),
            Self::AdminOnly => (S::FORBIDDEN, "forbidden", "that is an admin action"),
            Self::SignIn => (S::UNAUTHORIZED, "unauthorized", "sign in first"),
            Self::SignInAgain => (S::UNAUTHORIZED, "unauthorized", "sign in again"),
            Self::DevicePending => (S::FORBIDDEN, "device_pending", "this device is waiting to be approved"),
            Self::MustChangePassword => (S::FORBIDDEN, "must_change_password", "choose a new password before doing anything else"),
            Self::SessionInvalid => (S::UNAUTHORIZED, "session_invalid", "Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại"),
            Self::Disabled => (S::FORBIDDEN, "account_disabled", "Tài khoản này đã bị vô hiệu hóa"),
            Self::Credentials => (S::UNAUTHORIZED, "bad_credentials", "Tên đăng nhập hoặc mật khẩu không chính xác"),
            Self::TotpInvalid => (S::UNAUTHORIZED, "totp_invalid", "Mã xác thực hai bước không hợp lệ"),
            Self::InviteInvalid => (S::BAD_REQUEST, "invite_invalid", "Mã mời không hợp lệ"),
            Self::PhotoIndexInvalid => (S::BAD_REQUEST, "invalid_request", "Dữ liệu chỉ mục ảnh không hợp lệ"),
            Self::BadJson => (S::BAD_REQUEST, "invalid_json", "the request body could not be read"),
            Self::RateLimited => {
                let mut r = envelope(S::TOO_MANY_REQUESTS, "rate_limited", "too many requests, slow down");
                r.headers_mut().insert("retry-after", "1".parse().unwrap());
                return r;
            }
            Self::NotPorted => {
                (S::NOT_IMPLEMENTED, "not_ported", "Tính năng này chưa có trong bản Rust. Đặt LEGACY_BIN trỏ tới máy chủ Go để dùng.")
            }
            Self::Said(m) => (S::INTERNAL_SERVER_ERROR, "internal", m),
            // the detail is for the log: it can name paths and SQL
            Self::Internal(detail) => {
                tracing::error!(detail, "request failed");
                (S::INTERNAL_SERVER_ERROR, "internal", "Đã xảy ra lỗi trên máy chủ, vui lòng thử lại sau")
            }
        };
        envelope(status, code, message)
    }
}
