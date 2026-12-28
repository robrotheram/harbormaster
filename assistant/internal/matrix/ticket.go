package matrix

import (
	"fmt"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"agent-workbench/assistant/protocol"
)

var (
	createRequest = regexp.MustCompile(`(?i)^(?:(?:can|could|would) you )?(?:please )?(?:create|open|add|file|make|raise|draft) (?:me )?(?:(?:a|an|the) )?(?:new )?(?:ticket|task|issue)\b`)
	projectPrefix = regexp.MustCompile(`(?i)^in (?:project )?([^:]{1,128}):\s*(.*)$`)
	topicPrefix   = regexp.MustCompile(`(?i)^(?:(?:for|about|around|to|on|called|titled) )?(?:(?:the )?doing (?:some |a )?)?`)
	dataScience   = regexp.MustCompile(`(?i)\bdata[ -]?sci?e?nce\b`)
	reportTitle   = regexp.MustCompile(`(?i)^(?:a )?data science report\b`)
)

func ticketDraft(body string) (protocol.MatrixRequest, bool) {
	match := createRequest.FindStringIndex(body)
	if match == nil {
		return protocol.MatrixRequest{}, false
	}
	q := protocol.MatrixRequest{Command: "draft"}
	title := strings.Trim(strings.TrimSpace(body[match[1]:]), " :?.")
	if m := projectPrefix.FindStringSubmatch(title); m != nil {
		q.Project, title = strings.TrimSpace(m[1]), m[2]
	} else if strings.HasPrefix(strings.ToLower(title), "in ") {
		return q, true
	}
	title = topicPrefix.ReplaceAllString(title, "")
	title = dataScience.ReplaceAllString(title, "data science")
	title = reportTitle.ReplaceAllString(title, "Prepare a data science report")
	if title != "" {
		first, n := utf8.DecodeRuneInString(title)
		q.Title = string(unicode.ToUpper(first)) + title[n:]
	}
	return q, true
}

func ticketReply(ticket protocol.MatrixTicket, dashboard string) string {
	switch ticket.Status {
	case "title_required":
		return "What should the ticket cover? Try “Create a ticket for a data science report” with a short title."
	case "project_required":
		return "Which project should I use? Include it in the request, for example “Create a ticket in Demo: " + ticket.Title + "”."
	case "draft":
		text := fmt.Sprintf("Draft for %s · %s\n%s", ticket.Project, ticket.Kind, ticket.Title)
		if ticket.Description != "" {
			text += "\n" + ticket.Description
		}
		return text + "\n\nReply to this message with “yes” to add it to the board or “no” to cancel. This draft expires in 10 minutes."
	case "cancelled":
		return "Draft discarded."
	case "missing":
		return "I couldn’t match that reply to an active draft. Reply directly to the latest draft or ask me to create a new one."
	case "created":
		text := fmt.Sprintf("Created %s #%d · %s\nPlanned. No work has started.", ticket.Project, ticket.Number, ticket.Title)
		if dashboard != "" {
			text += "\n" + dashboard + "/app/projects/" + ticket.ProjectID + "/team?work=" + ticket.Work
		}
		return text
	}
	return "I couldn’t confirm the ticket. Check the board before retrying."
}
