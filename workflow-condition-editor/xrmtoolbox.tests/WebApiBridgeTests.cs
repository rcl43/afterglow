using System;
using Afterglow.WorkflowConditions;
using Newtonsoft.Json.Linq;
using Xunit;

public class WebApiBridgeTests
{
    [Fact]
    public void Accepts_the_requests_the_editor_makes()
    {
        var get = WebApiBridge.Parse("{\"id\":1,\"method\":\"GET\",\"path\":\"workflows?$select=name&$filter=category eq 0\",\"body\":null}");
        Assert.Equal(1, get.Id);
        Assert.Equal("GET", get.Method.Method);
        Assert.Equal("workflows?$select=name&$filter=category eq 0", get.Path);

        var patch = WebApiBridge.Parse("{\"id\":2,\"method\":\"PATCH\",\"path\":\"workflows(6f1c3a2b-1d2e-4f50-9a8b-7c6d5e4f3a21)\",\"body\":\"{\\\"statecode\\\":0,\\\"statuscode\\\":1}\"}");
        Assert.Equal("PATCH", patch.Method.Method);
        Assert.Equal("{\"statecode\":0,\"statuscode\":1}", patch.Body);
    }

    [Theory]
    [InlineData("{\"id\":1,\"method\":\"DELETE\",\"path\":\"workflows(1)\"}", "aren't allowed")]
    [InlineData("{\"id\":1,\"method\":\"POST\",\"path\":\"workflows\",\"body\":\"{}\"}", "aren't allowed")]
    [InlineData("{\"id\":1,\"method\":\"GET\",\"path\":\"https://evil.example/x\"}", "isn't a Web API path")]
    [InlineData("{\"id\":1,\"method\":\"GET\",\"path\":\"/api/data/v9.2/accounts\"}", "isn't a Web API path")]
    [InlineData("{\"id\":1,\"method\":\"GET\",\"path\":\"../../XRMServices\"}", "isn't a Web API path")]
    [InlineData("{\"id\":1,\"method\":\"PATCH\",\"path\":\"accounts(1)\",\"body\":\"{}\"}", "Only workflows")]
    [InlineData("{\"id\":1,\"method\":\"PATCH\",\"path\":\"workflows(1)\",\"body\":\"not json\"}", "JSON object")]
    [InlineData("{\"id\":1,\"method\":\"GET\",\"path\":\"workflows\",\"body\":\"{}\"}", "can't have a body")]
    [InlineData("{\"method\":\"GET\",\"path\":\"workflows\"}", "no id")]
    [InlineData("nonsense", "isn't JSON")]
    public void Refuses_anything_else(string json, string reason)
    {
        var ex = Assert.Throws<ArgumentException>(() => WebApiBridge.Parse(json));
        Assert.Contains(reason, ex.Message);
    }

    [Fact]
    public void Replies_in_the_shape_the_page_expects()
    {
        var reply = JObject.Parse(WebApiBridge.Reply(7, new WebApiBridge.Result { Status = 400, Body = "{\"error\":{\"message\":\"Bad\"}}" }));
        Assert.Equal(7, (long)reply["id"]);
        Assert.Equal(400, (int)reply["status"]);
        Assert.Equal("{\"error\":{\"message\":\"Bad\"}}", (string)reply["body"]);

        var unreadable = JObject.Parse(WebApiBridge.ReplyToUnreadable("{\"id\":9,\"method\":\"DELETE\"}", "DELETE requests aren't allowed."));
        Assert.Equal(9, (long)unreadable["id"]);
        Assert.Equal(0, (int)unreadable["status"]);
        Assert.Equal("DELETE requests aren't allowed.", (string)unreadable["error"]);
    }
}
