//! Keep locally visible evidence separate from automatic cross-CLI context.

pub(crate) fn sensitive_path(path: &str) -> bool {
    path.split(['/', '\\']).any(|component| {
        let name = component.to_ascii_lowercase();
        name == ".env"
            || name.starts_with(".env.")
            || name.ends_with(".env")
            || name.starts_with("id_rsa")
            || name.starts_with("id_ed25519")
            || matches!(
                name.as_str(),
                ".ssh"
                    | ".aws"
                    | ".gnupg"
                    | ".docker"
                    | ".kube"
                    | ".git-credentials"
                    | ".netrc"
                    | "_netrc"
                    | ".npmrc"
                    | ".pypirc"
                    | ".htpasswd"
                    | ".secrets"
                    | "secrets"
                    | "credentials"
                    | "credentials.json"
                    | "auth.json"
                    | "secrets.json"
                    | "token.json"
                    | "tokens.json"
                    | "kubeconfig"
                    | "application_default_credentials.json"
            )
            || [".pem", ".key", ".ppk", ".pfx", ".p12", ".jks", ".keystore"]
                .iter()
                .any(|suffix| name.ends_with(suffix))
            || [
                "credential",
                "service-account",
                "service_account",
                "client_secret",
            ]
            .iter()
            .any(|prefix| name.starts_with(prefix) && name.ends_with(".json"))
    })
}

fn credential_key(key: &str) -> bool {
    let normal: String = key
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .flat_map(char::to_lowercase)
        .collect();
    [
        "apikey",
        "apitoken",
        "accesstoken",
        "refreshtoken",
        "authtoken",
        "accesskey",
        "accesskeyid",
        "privatekey",
        "secretkey",
        "sessionkey",
        "sessiontoken",
        "clientsecret",
        "bearertoken",
        "password",
        "passwd",
        "credentials",
        "authorization",
    ]
    .iter()
    .any(|suffix| normal.ends_with(suffix))
        || matches!(normal.as_str(), "token" | "secret" | "pwd")
}

fn credential_assignment(line: &str) -> bool {
    line.match_indices(['=', ':', '：'])
        .any(|(index, separator)| {
            let lhs = line[..index].trim_end();
            let key = lhs
                .trim_end_matches(['"', '\'', '?'])
                .rsplit(|ch: char| !ch.is_ascii_alphanumeric() && ch != '_' && ch != '-')
                .next()
                .unwrap_or_default();
            let rhs = line[index + separator.len()..].trim_start();
            let field = lhs.ends_with(['"', '\''])
                || rhs.starts_with(['"', '\'', '`'])
                || rhs.is_empty()
                || lhs.trim_start_matches([' ', '+', '-']).len() == key.len();
            (separator == "=" || field) && credential_key(key)
                || [
                    "api key",
                    "access token",
                    "client secret",
                    "private key",
                    "password",
                ]
                .iter()
                .any(|name| lhs.trim_end_matches(['"', '\'']).ends_with(name))
        })
}

pub(crate) fn contains_secret(text: &str) -> bool {
    const TOKEN_PREFIXES: &[(&str, usize)] = &[
        ("sk-", 14),
        ("sk_live_", 14),
        ("ghp_", 14),
        ("github_pat_", 14),
        ("ghu_", 14),
        ("gho_", 14),
        ("glpat-", 14),
        ("xoxb-", 14),
        ("xoxp-", 14),
        ("aiza", 25),
        ("akia", 16),
        ("asia", 16),
        ("ya29.", 16),
        ("npm_", 14),
        ("hf_", 16),
        ("pypi-", 14),
    ];
    let text = text.to_ascii_lowercase();
    if text.contains("-----begin ") && text.contains("private key-----") {
        return true;
    }
    text.lines().any(|line| {
        credential_assignment(line)
            || [
                "bearer ",
                "authorization: basic ",
                "--api-key ",
                "--token ",
                "--password ",
            ]
            .iter()
            .any(|marker| line.contains(marker))
            || TOKEN_PREFIXES.iter().any(|(prefix, minimum)| {
                line.match_indices(prefix).any(|(i, _)| {
                    line[i + prefix.len()..]
                        .bytes()
                        .take_while(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(byte))
                        .take(*minimum)
                        .count()
                        == *minimum
                })
            })
            || line.split("://").skip(1).any(|rest| {
                let authority = rest
                    .split(|ch: char| ch == '/' || ch == '?' || ch.is_whitespace())
                    .next()
                    .unwrap_or_default();
                authority
                    .rsplit_once('@')
                    .is_some_and(|(userinfo, _)| userinfo.contains(':'))
            })
    })
}

pub(crate) fn safe_context(text: &str) -> &str {
    if contains_secret(text) {
        "［可能包含凭据的内容已从交接上下文中省略］"
    } else {
        text
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distinguishes_common_secrets_and_normal_source_or_conversation() {
        for value in [
            "config/.env.local",
            "secrets/client.json",
            ".ssh/work",
            "dev/worker.key",
            "config/credentials.json",
            "docs/service-account-stage.json",
        ] {
            assert!(sensitive_path(value));
        }
        for value in [
            "const stageAccessToken = \"synthetic\";",
            "\"private_key\":",
            "Authorization: Bearer synthetic",
            "https://user:password@example.test/abc",
            "const value = \"sk-test-synthetic-fixture-credential\";",
            "-----BEGIN RSA PRIVATE KEY-----\nfake-data\n-----END RSA PRIVATE KEY-----",
        ] {
            assert!(contains_secret(value));
            assert_ne!(safe_context(value), value);
        }
        assert!(!sensitive_path("docs/README.md"));
        assert!(!contains_secret("fn parse(token: String) {}"));
        assert_eq!(
            safe_context("升级版本并运行回归测试"),
            "升级版本并运行回归测试"
        );
    }
}
