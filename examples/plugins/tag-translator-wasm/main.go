package main

import (
	"strings"

	"github.com/nayaccr/nyagallery/sdk/go/nyaplugin"
)

var dictionary = map[string]map[string]string{
	"初音ミク":     {"zh-CN": "初音未来", "en-US": "Hatsune Miku"},
	"オリジナル":    {"zh-CN": "原创", "en-US": "original"},
	"女の子":      {"zh-CN": "少女", "en-US": "girl"},
	"風景":       {"zh-CN": "风景", "en-US": "scenery"},
	"背景":       {"zh-CN": "背景", "en-US": "background"},
	"セーラー服":    {"zh-CN": "水手服", "en-US": "sailor uniform"},
	"ツインテール":   {"zh-CN": "双马尾", "en-US": "twintails"},
	"青空":       {"zh-CN": "蓝天", "en-US": "blue sky"},
	"星空":       {"zh-CN": "星空", "en-US": "starry sky"},
	"桜":        {"zh-CN": "樱花", "en-US": "cherry blossoms"},
	"original": {"zh-CN": "原创", "en-US": "original"},
	"scenery":  {"zh-CN": "风景", "en-US": "scenery"},
}

func main() {
	nyaplugin.Serve(func(req nyaplugin.Request) (any, error) {
		locale := "zh-CN"
		if v, ok := req.Config["target_locale"].(string); ok && v != "" {
			locale = v
		}
		if v, ok := req.Payload["locale"].(string); ok && v != "" {
			locale = v
		}

		translations := map[string]string{}
		if rawList, ok := req.Payload["tags"].([]any); ok {
			for _, item := range rawList {
				tag, ok := item.(string)
				if !ok {
					continue
				}
				key := strings.TrimSpace(tag)
				if entry, found := dictionary[key]; found {
					if val, ok := entry[locale]; ok {
						translations[key] = val
					}
				} else if entry, found := dictionary[strings.ToLower(key)]; found {
					if val, ok := entry[locale]; ok {
						translations[key] = val
					}
				}
			}
		}
		return map[string]any{
			"locale":       locale,
			"translations": translations,
		}, nil
	})
}
