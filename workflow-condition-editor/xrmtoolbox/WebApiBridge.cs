using System;
using System.Net.Http;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace Afterglow.WorkflowConditions
{
    /// <summary>
    /// The page posts { id, method, path, body } and gets { id, status, body, error } back.
    /// This class checks a request and builds the reply; EditorControl runs it against
    /// the XrmToolBox connection. Only GET and PATCH on relative Web API paths are allowed,
    /// which is all the editor uses.
    /// </summary>
    public static class WebApiBridge
    {
        public sealed class Request
        {
            public long Id;
            public HttpMethod Method;
            public string Path;
            public string Body;
        }

        public sealed class Result
        {
            public int Status;
            public string Body;
            public string Error;
        }

        /// <summary>Parses and checks a message from the page. Throws ArgumentException when it isn't allowed.</summary>
        public static Request Parse(string json)
        {
            JObject o;
            try
            {
                o = JObject.Parse(json ?? "");
            }
            catch (JsonException)
            {
                throw new ArgumentException("The request isn't JSON.");
            }

            var id = o.Value<long?>("id") ?? throw new ArgumentException("The request has no id.");
            var method = (o.Value<string>("method") ?? "").ToUpperInvariant();
            var path = o.Value<string>("path") ?? "";
            var body = o.Value<string>("body");

            HttpMethod httpMethod;
            if (method == "GET") httpMethod = HttpMethod.Get;
            else if (method == "PATCH") httpMethod = new HttpMethod("PATCH");
            else throw new ArgumentException($"{method} requests aren't allowed.");

            // A relative Web API path such as "workflows(<id>)?$select=name". Nothing that
            // could point the connection somewhere else.
            if (path.Length == 0 || path.StartsWith("/") || path.Contains("://") || path.Contains("..") || path.Contains("\\") || path.Contains("\r") || path.Contains("\n"))
                throw new ArgumentException("That path isn't a Web API path.");
            if (httpMethod == HttpMethod.Get && body != null)
                throw new ArgumentException("GET requests can't have a body.");
            if (httpMethod.Method == "PATCH")
            {
                if (!path.StartsWith("workflows(", StringComparison.Ordinal))
                    throw new ArgumentException("Only workflows can be changed.");
                try
                {
                    JObject.Parse(body ?? "");
                }
                catch (JsonException)
                {
                    throw new ArgumentException("A PATCH body must be a JSON object.");
                }
            }

            return new Request { Id = id, Method = httpMethod, Path = path, Body = body };
        }

        /// <summary>The JSON reply for the page.</summary>
        public static string Reply(long id, Result result)
        {
            return new JObject
            {
                ["id"] = id,
                ["status"] = result.Status,
                ["body"] = result.Body,
                ["error"] = result.Error,
            }.ToString(Formatting.None);
        }

        /// <summary>Reply for a request that couldn't be read at all.</summary>
        public static string ReplyToUnreadable(string json, string error)
        {
            long id = 0;
            try
            {
                id = JObject.Parse(json ?? "").Value<long?>("id") ?? 0;
            }
            catch (JsonException)
            {
                // no id to answer
            }
            return Reply(id, new Result { Status = 0, Error = error });
        }
    }
}
