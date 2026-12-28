package matrix

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"agent-workbench/assistant/protocol"
)

var (
	ticketRef          = regexp.MustCompile(`(?:#|(?:task|ticket|issue) +#?)([1-9][0-9]{0,8})\b`)
	boardTopic         = regexp.MustCompile(`\b(tasks?|tickets?|issues?|backlog|board|to[ -]?dos?|outstanding work|open work|work left)\b`)
	teamQuestion       = regexp.MustCompile(`\b(what (do|should|can|must) we|what needs (doing|to be done)|what[’']s (left|next)|what (is|are) (left|next)|what work|what[’']s on our plate)\b`)
	attention          = regexp.MustCompile(`\b(my (day|list|actions?|priorities|tasks?|to[ -]?dos?)|for me|my attention|on my plate|what (do|should|can|must) i|my agenda|today[’']s (actions?|priorities))\b`)
	projectPreposition = regexp.MustCompile(` (?:for|in|on) (?:the project |project )?`)
	openExisting       = regexp.MustCompile(`^(?:(?:can|could|would) you )?(?:please )?open (?:the )?(?:ticket|issue|task) #?[1-9][0-9]*\b`)
	actionPrefix       = regexp.MustCompile(`^(?:(?:can|could|would|will) you )?(?:please )?(?:go ahead and )?`)
	followUp           = regexp.MustCompile(`^(?:is (?:it|that|this|that task) (?:actually |still )?(?:running|blocked|done|finished|ready for review)|(?:what is|what['’]s) (?:its|the) status|(?:tell me more|give me more details)(?: about (?:it|that))?|what does (?:it|that) involve|has (?:it|that) (?:started|finished))$`)
)

// These messages never go to the control plane. An unsupported action
// should not fall through to a board lookup just because it mentions a task.
var localAnswers = map[string]string{
	"help":                "I can show open tasks, check a ticket’s status, list what needs your attention and draft a ticket. Try “What’s blocked?” or “Tell me about #3”.",
	"start_unavailable":   "I can’t start work from Matrix. Open the task in Harbormaster to start a run.",
	"stop_unavailable":    "I can’t cancel runs from Matrix. Use the run controls in Harbormaster.",
	"edit_unavailable":    "I can’t edit existing tickets from Matrix. Open the task on the board to change it.",
	"publish_unavailable": "I can’t publish notes or exchanges from Matrix.",
	"inbox_unavailable":   "I can’t read exchanges or the inbox from Matrix.",
	"preview_unavailable": "I can’t access previews or evidence from Matrix.",
	"history_unavailable": "I can show a task’s current status, but I can’t read run history or logs from Matrix.",
	"reply_needed":        "Use Matrix’s Reply on the draft and send “yes” to create the ticket or “no” to cancel.",
	"one_filter":          "Ask about one status at a time, for example “What’s blocked?”.",
	"which_task":          "Which task do you mean? Include its number, for example “Tell me about #3”.",
}

var unsupportedActions = []struct {
	pattern *regexp.Regexp
	command string
}{
	{regexp.MustCompile(`^(?:start|run|execute|retry|rerun|restart|launch|resume|kick off|work on|dispatch)\b`), "start_unavailable"},
	{regexp.MustCompile(`^(?:cancel|stop|pause|abort|kill)\b`), "stop_unavailable"},
	{regexp.MustCompile(`^(?:move|assign|reassign|rename|close|reopen|update|mark|edit|archive|delete|change|approve|merge|complete|set|prioriti[sz]e)\b`), "edit_unavailable"},
	{regexp.MustCompile(`^(?:publish|post|submit|write|(?:share|send) (?:a |the )?(?:note|exchange|message))\b`), "publish_unavailable"},
	{regexp.MustCompile(`\b(?:exchanges?|inbox)\b`), "inbox_unavailable"},
	{regexp.MustCompile(`\b(?:previews?|evidence)\b`), "preview_unavailable"},
	{regexp.MustCompile(`\b(?:attempts?|logs?|run history)\b`), "history_unavailable"},
}

type taskFilter struct {
	pattern                 *regexp.Regexp
	singular, plural, empty string
}

var filters = map[string]taskFilter{
	"progress": {regexp.MustCompile(`\bin progress\b`), "task in progress", "tasks in progress", "No tasks are in progress."},
	"running":  {regexp.MustCompile(`\brunning\b`), "running task", "running tasks", "No tasks are running."},
	"review":   {regexp.MustCompile(`\b(?:(?:ready|waiting|up) for review|(?:needs?|awaiting|in|pending) review|to review)\b`), "task ready for review", "tasks ready for review", "No tasks are ready for review."},
	"blocked":  {regexp.MustCompile(`\b(?:blocked|stuck|blockers)\b`), "blocked task", "blocked tasks", "No tasks are blocked."},
	"failed":   {regexp.MustCompile(`\b(?:failed|failures)\b`), "failed task", "failed tasks", "No tasks have failed."},
	"planned":  {regexp.MustCompile(`\bplanned\b`), "planned task", "planned tasks", "No tasks are planned."},
	"done":     {regexp.MustCompile(`\b(?:completed|finished|done|closed)\b`), "completed task", "completed tasks", "No tasks are complete."},
}

func taskQuery(text string) (string, string) {
	// Look from the end so that “for review in Book Nook” keeps the status.
	prepositions := projectPreposition.FindAllStringIndex(text, -1)
	for i := len(prepositions) - 1; i >= 0; i-- {
		at := prepositions[i]
		name := text[at[1]:]
		switch name {
		case "the board", "our board", "the backlog", "progress", "today", "us", "review", "the team", "this project", "our project", "the project", "the day", "me", "the moment", "the queue":
			return text, ""
		}
		if len(name) > 0 && len(name) <= 128 && !ticketRef.MatchString(name) && !strings.HasPrefix(name, "#") {
			return text[:at[0]], name
		}
	}
	return text, ""
}

// Parse ticket requests before project filters. Only a reply to an
// encrypted draft can confirm a write.
func understand(body string) protocol.MatrixRequest {
	parts := strings.Fields(body)
	if len(parts) == 2 && parts[0] == "!link" {
		return protocol.MatrixRequest{Command: "link", Code: parts[1]}
	}
	body = strings.Join(parts, " ")
	text := strings.Trim(strings.ToLower(body), " .!?")
	if !openExisting.MatchString(text) {
		if q, ok := ticketDraft(body); ok {
			return q
		}
	}
	switch text {
	case "today", "what about today", "what's on today", "what’s on today":
		return protocol.MatrixRequest{Command: "today"}
	case "yes", "yes please", "confirm", "create it", "yes, create it", "no", "cancel", "discard":
		return protocol.MatrixRequest{Command: "reply_needed"}
	case "unlink":
		if strings.TrimSpace(body) == "!unlink" {
			return protocol.MatrixRequest{Command: "unlink"}
		}
	case "hi", "hello", "hey", "help", "what can you do", "how does this work":
		return protocol.MatrixRequest{Command: "help"}
	case "":
		return protocol.MatrixRequest{}
	}
	action := actionPrefix.ReplaceAllString(text, "")
	for _, a := range unsupportedActions {
		if a.pattern.MatchString(action) {
			return protocol.MatrixRequest{Command: a.command}
		}
	}
	if followUp.MatchString(text) {
		return protocol.MatrixRequest{Command: "follow_up"}
	}
	q := protocol.MatrixRequest{Command: "tasks"}
	if ref := ticketRef.FindStringSubmatch(text); ref != nil {
		q.Number, _ = strconv.Atoi(ref[1])
	}
	if q.Number == 0 && attention.MatchString(text) {
		return protocol.MatrixRequest{Command: "today"}
	}
	topic, project := taskQuery(text)
	if q.Number == 0 {
		// “What needs to be done?” asks for outstanding work.
		topic = strings.ReplaceAll(topic, "to be done", "to do")
		for name, f := range filters {
			if f.pattern.MatchString(topic) {
				if q.Filter != "" {
					return protocol.MatrixRequest{Command: "one_filter"}
				}
				q.Filter = name
			}
		}
	}
	if q.Number == 0 && q.Filter == "" && !teamQuestion.MatchString(text) && !boardTopic.MatchString(text) {
		if strings.HasSuffix(strings.TrimSpace(body), "?") {
			return protocol.MatrixRequest{Command: "help"}
		}
		return protocol.MatrixRequest{}
	}
	q.Project = project
	return q
}

func taskStatus(t protocol.MatrixTask) string {
	state := strings.ReplaceAll(t.State, "_", " ")
	if t.Stage == "running" && (t.State == "draft" || t.State == "planned" || t.State == "in_progress") {
		return "The board shows running, but the work record says " + state + ". Execution isn’t confirmed."
	}
	if t.Stage == "review" && t.State == "awaiting_review" {
		return "Ready for review."
	}
	if t.State == "running" && t.Stage != "running" {
		return "The work is running. The board still shows " + t.Stage + "."
	}
	if t.State == "planned" {
		return "Planned. No run is confirmed."
	}
	if t.State == "draft" {
		return "Draft. No run is confirmed."
	}
	if t.State == "in_progress" {
		return "In progress on the board. No run is confirmed."
	}
	if state == "" {
		state = t.Stage
	}
	if state == "" {
		return "Status unavailable."
	}
	return strings.ToUpper(state[:1]) + state[1:] + "."
}

func formatTasks(q protocol.MatrixRequest, result protocol.MatrixResponse) string {
	n := result.Total
	label, filtered := filters[q.Filter]
	if n == 0 && filtered {
		return label.empty
	}
	if n == 0 {
		if q.Number > 0 {
			return fmt.Sprintf("I couldn’t find task #%d on the boards you can access.", q.Number)
		}
		if q.Project != "" {
			return "I couldn’t find open tasks for that project."
		}
		return "There are no open tasks on your boards."
	}
	var lines []string
	if q.Number == 0 {
		if !filtered {
			label.singular, label.plural = "open task", "open tasks"
		}
		if n == 1 {
			lines = append(lines, "There’s one "+label.singular+".")
		} else {
			lines = append(lines, fmt.Sprintf("There are %d %s.", n, label.plural))
		}
	}
	for _, t := range result.Tasks {
		ref := strings.Join(strings.Fields(t.Project), " ")
		if t.Number > 0 {
			ref += fmt.Sprintf(" #%d", t.Number)
		}
		title := strings.Join(strings.Fields(t.Title), " ")
		if title != "" {
			ref += " · " + title
		}
		line := ref + "\n" + taskStatus(t)
		if t.Description != "" && n <= 3 {
			line += "\n" + strings.TrimSpace(t.Description)
		}
		lines = append(lines, line)
	}
	if n > len(result.Tasks) {
		lines = append(lines, fmt.Sprintf("%d more on the board.", n-len(result.Tasks)))
	}
	return strings.Join(lines, "\n\n")
}
