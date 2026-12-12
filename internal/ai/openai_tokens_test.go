package ai

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

// An OpenAI endpoint that, like OpenAI's reasoning models, refuses max_tokens.
type tokenLimitServer struct {
	mu     sync.Mutex
	bodies []map[string]any
}

func (s *tokenLimitServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	s.mu.Lock()
	s.bodies = append(s.bodies, body)
	s.mu.Unlock()
	if _, ok := body["max_tokens"]; ok {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":{"message":"Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.","type":"invalid_request_error","param":"max_tokens","code":"unsupported_parameter"}}`)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = io.WriteString(w, `{"model":"m","choices":[{"message":{"content":"{\"ok\":true}"},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}`)
}

func (s *tokenLimitServer) sent() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]map[string]any(nil), s.bodies...)
}

var tokenLimitSchema = map[string]any{"type": "object", "properties": map[string]any{"ok": map[string]any{"type": "boolean"}}}

// GPT-5 and the o-series get max_completion_tokens from the first request, with room
// for their reasoning on top of what the feature asked for.
func TestOpenAIReasoningModelsGetMaxCompletionTokens(t *testing.T) {
	srv := &tokenLimitServer{}
	ts := httptest.NewServer(srv)
	defer ts.Close()
	p := NewOpenAI(ts.URL, "k")
	for _, model := range []string{"gpt-5.1", "gpt-5-mini", "o3", "o4-mini"} {
		if _, err := p.Complete(context.Background(), Request{Model: model, MaxTokens: 400, Messages: []Message{UserText("x")}}); err != nil {
			t.Fatalf("%s: %v", model, err)
		}
	}
	for _, b := range srv.sent() {
		if _, ok := b["max_tokens"]; ok || b["max_completion_tokens"] != float64(400+reasoningHeadroom) {
			t.Fatalf("%v: %v", b["model"], b)
		}
	}
	if openAIReasoningModel("gpt-4.1-mini") || openAIReasoningModel("llama3.1") || openAIReasoningModel("ollama") || !openAIReasoningModel("openai/gpt-5.1") {
		t.Fatal("reasoning model names")
	}
}

// A model known only by a deployment name (Azure) that refuses max_tokens is sent
// max_completion_tokens from then on, and the refusal leaves structured output alone.
func TestOpenAILearnsMaxCompletionTokens(t *testing.T) {
	srv := &tokenLimitServer{}
	ts := httptest.NewServer(srv)
	defer ts.Close()
	p := NewOpenAI(ts.URL, "k")
	req := Request{Model: "support-prod", MaxTokens: 300, Messages: []Message{UserText("x")}, JSONSchema: tokenLimitSchema}
	for range 2 {
		if _, err := p.Complete(context.Background(), req); err != nil {
			t.Fatal(err)
		}
	}
	sent := srv.sent()
	if len(sent) != 3 {
		t.Fatalf("%d requests: %v", len(sent), sent)
	}
	if _, ok := sent[0]["max_tokens"]; !ok {
		t.Fatalf("first request: %v", sent[0])
	}
	for _, b := range sent[1:] {
		if _, ok := b["max_tokens"]; ok || b["max_completion_tokens"] != float64(300+reasoningHeadroom) {
			t.Fatalf("after the refusal: %v", b)
		}
		if rf, _ := b["response_format"].(map[string]any); rf["type"] != "json_schema" {
			t.Fatalf("structured output stepped down: %v", b["response_format"])
		}
	}
	if p.jsonMode.Load() != 2 {
		t.Fatalf("json mode %d", p.jsonMode.Load())
	}
}

// Other models keep max_tokens, which every OpenAI-compatible server accepts.
func TestOpenAIOtherModelsKeepMaxTokens(t *testing.T) {
	var got map[string]any
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewDecoder(r.Body).Decode(&got)
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"model":"m","choices":[{"message":{"content":"hi"},"finish_reason":"stop"}]}`)
	}))
	defer ts.Close()
	if _, err := NewOpenAI(ts.URL, "k").Complete(context.Background(), Request{Model: "gpt-4.1-mini", MaxTokens: 100, Messages: []Message{UserText("x")}}); err != nil {
		t.Fatal(err)
	}
	if got["max_tokens"] != float64(256) || got["max_completion_tokens"] != nil {
		t.Fatalf("%v", got)
	}
}
