//! Read only model identifiers and display names. Provider credentials are
//! deliberately absent from the deserialization schema and from IPC.
use super::*;
use serde_json::{json, Value};

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Settings {
    config: Catalog,
}
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Catalog {
    provider_config_rules: Providers,
    model_config_rules: Models,
}
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Providers {
    provider_rules: Vec<Provider>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Provider {
    provider_id: String,
    #[serde(default)]
    provider_name: String,
}
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Models {
    provider_model_rules: Vec<Rule>,
    manual_provider_model_rules: Vec<Rule>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rule {
    provider_id: String,
    model_id: String,
    config: Enabled,
}
#[derive(Deserialize)]
struct Enabled {
    #[serde(default)]
    enabled: bool,
}

fn catalog(reader: impl std::io::Read) -> Result<Vec<Value>> {
    let cfg = serde_json::from_reader::<_, Settings>(reader)
        .map_err(|_| anyhow::anyhow!("ZCode 模型目录格式不兼容，请检查版本和配置"))?
        .config;
    let names: HashMap<_, _> = cfg
        .provider_config_rules
        .provider_rules
        .into_iter()
        .map(|p| (p.provider_id, p.provider_name))
        .collect();
    let mut options = vec![];
    let mut seen = HashSet::new();
    let rules = cfg.model_config_rules;
    for rule in rules
        .manual_provider_model_rules
        .into_iter()
        .chain(rules.provider_model_rules)
    {
        let (provider, model) = (rule.provider_id, rule.model_id);
        let Some(name) = names.get(&provider) else {
            continue;
        };
        let id = format!("zcode:{}", json!([provider, model]));
        if !seen.insert(id.clone())
            || !rule.config.enabled
            || id.chars().count() > 256
            || [&provider, &model]
                .iter()
                .any(|s| s.trim().is_empty() || s.chars().any(char::is_control))
        {
            continue;
        }
        let label = if name.trim().is_empty() {
            &provider
        } else {
            name
        };
        options.push(json!({"value":id,"label":format!("{label} · {model}")}));
    }
    Ok(options)
}

fn read() -> Result<Vec<Value>> {
    let path = std::env::var_os("ZCODE_PERSONAL_PROVIDER_CONFIG_FILE")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            crate::runtime::zcode::zcode_data_base_dir()
                .map(|p| p.join(".zcode/v2/provider_config.json"))
        })
        .context("找不到 ZCode 配置目录")?;
    let file = std::fs::File::open(path).context("请先在 ZCode 中配置模型供应商")?;
    ensure!(
        file.metadata()?.len() <= 16 * 1024 * 1024,
        "ZCode 模型目录过大"
    );
    catalog(std::io::BufReader::new(file))
}

pub(crate) fn selection(value: &str) -> Result<Value> {
    let raw = value
        .strip_prefix("zcode:")
        .context("请选择 ZCode 提供的模型")?;
    let [provider, model]: [String; 2] = serde_json::from_str(raw).context("ZCode 模型标识无效")?;
    ensure!(
        read()?.iter().any(|item| item["value"] == value),
        "已选择的 ZCode 模型已停用或不存在，请重新选择"
    );
    Ok(json!({"providerId":provider,"modelId":model}))
}

#[tauri::command]
pub(crate) async fn bot_zcode_models() -> Result<Value, String> {
    crate::blocking_command(|| {
        read()
            .map(|model| json!({"model":model,"reasoning":[]}))
            .map_err(crate::to_err)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provider_and_model_are_paired_without_credentials() {
        let data = json!({"config":{"providerConfigRules":{"providerRules":[{"providerId":"alpha","providerName":"A","config":{"apiKey":"never-export"}}]},
            "modelConfigRules":{"providerModelRules":[{"providerId":"alpha","modelId":"org/a","config":{"enabled":true}},
            {"providerId":"alpha","modelId":"disabled","config":{"enabled":false}}]}}});
        let result = catalog(data.to_string().as_bytes()).unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0]["value"], r#"zcode:["alpha","org/a"]"#);
        assert!(!json!(result).to_string().contains("never-export"));
    }
    #[test]
    #[ignore = "reads local model ids only"]
    fn installed_catalog() -> Result<()> {
        let opts = read()?;
        let first = opts.first().context("没有可用模型")?["value"]
            .as_str()
            .unwrap();
        assert!(selection(first)?["modelId"].is_string());
        println!("Active ZCode model choices: {}", opts.len());
        Ok(())
    }
}
