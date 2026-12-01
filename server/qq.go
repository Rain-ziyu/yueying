package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
)

func qqGet(ctx context.Context, path string, params url.Values, result any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://graph.qq.com/"+path+"?"+params.Encode(), nil)
	if err == nil {
		resp, err := socialClient.Do(req)
		if err == nil {
			defer resp.Body.Close()
			if resp.StatusCode == http.StatusOK && json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(result) == nil {
				return nil
			}
		}
	}
	return fault{502, "暂时无法读取 QQ 授权信息，请重新登录"}
}

func qqIdentity(ctx context.Context, appID, token, subject string) (identityProfile, error) {
	if subject == "" {
		var me struct {
			ClientID string `json:"client_id"`
			OpenID   string `json:"openid"`
		}
		if err := qqGet(ctx, "oauth2.0/me", url.Values{"access_token": {token}, "fmt": {"json"}}, &me); err != nil {
			return identityProfile{}, err
		}
		if me.OpenID == "" || me.ClientID != appID {
			return identityProfile{}, bad("QQ 未确认本应用的用户身份")
		}
		subject = me.OpenID
	}
	return identityProfile{Subject: subject, loadProfile: func(ctx context.Context) (identityProfile, error) {
		var info struct {
			Ret      *int
			Nickname string
			Large    string `json:"figureurl_qq_2"`
			Small    string `json:"figureurl_qq_1"`
			Avatar   string `json:"figureurl_2"`
		}
		q := url.Values{"access_token": {token}, "oauth_consumer_key": {appID}, "openid": {subject}, "format": {"json"}}
		if err := qqGet(ctx, "user/get_user_info", q, &info); err != nil {
			return identityProfile{}, err
		}
		if info.Ret == nil || *info.Ret != 0 {
			return identityProfile{}, fault{502, "QQ 未返回已授权的用户资料，请重新登录"}
		}
		for _, raw := range []string{info.Large, info.Small, info.Avatar} {
			u, err := url.Parse(raw)
			if err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.User == nil && u.Port() == "" && strings.HasSuffix(strings.ToLower(u.Hostname()), ".qlogo.cn") {
				u.Scheme = "https"
				return identityProfile{Subject: subject, Name: info.Nickname, Avatar: u.String()}, nil
			}
		}
		return identityProfile{Subject: subject, Name: info.Nickname}, nil
	}}, nil
}
