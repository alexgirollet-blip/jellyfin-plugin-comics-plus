using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using Jellyfin.Plugin.ComicsPlus.Core;
using Jellyfin.Plugin.ComicsPlus.Web;
using Xunit;

namespace Jellyfin.Plugin.ComicsPlus.Tests;

public class CoreTests
{
    [Fact]
    public void NaturalOrderPutsPage2BeforePage10()
    {
        var sorted = new[] { "p10.jpg", "p2.jpg", "p1.jpg", "P03.jpg" }.OrderBy(x => x, NaturalComparer.Instance).ToArray();
        Assert.Equal(new[] { "p1.jpg", "p2.jpg", "P03.jpg", "p10.jpg" }, sorted);
    }

    [Fact]
    public void PageListKeepsImagesOnly()
    {
        var pages = ComicArchive.BuildPageList(new[] { "__MACOSX/._1.jpg", "b/", "10.png", "2.jpg", "ComicInfo.xml", ".hidden.jpg", "Thumbs.db" });
        Assert.Equal(new[] { "2.jpg", "10.png" }, pages.Select(p => p.EntryName).ToArray());
        Assert.Equal("image/png", pages[1].ContentType);
    }

    [Fact]
    public void ReadsPagesFromACbz()
    {
        var path = Path.Combine(Path.GetTempPath(), "cp-" + Guid.NewGuid().ToString("N") + ".cbz");
        try
        {
            using (var zip = ZipFile.Open(path, ZipArchiveMode.Create))
            {
                foreach (var n in new[] { "2.jpg", "10.jpg", "1.jpg" })
                {
                    using var w = zip.CreateEntry(n).Open();
                    w.Write(System.Text.Encoding.ASCII.GetBytes("img" + n));
                }
            }

            var pages = ComicArchive.GetPages(path);
            Assert.Equal(new[] { "1.jpg", "2.jpg", "10.jpg" }, pages.Select(p => p.EntryName).ToArray());
            using var ms = new MemoryStream();
            ComicArchive.WritePage(path, pages[2], ms);
            Assert.Equal("img10.jpg", System.Text.Encoding.ASCII.GetString(ms.ToArray()));
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Fact]
    public void ProgressFinishesOnLastPageAndCountsOnce()
    {
        var d = new UserData();
        var t = new DateTime(2027, 1, 5, 10, 0, 0, DateTimeKind.Utc);
        UserDataStore.RecordProgress(d, "a", 3, 10, 20, t);
        Assert.False(d.Progress["a"].Finished);
        UserDataStore.RecordProgress(d, "a", 9, 10, 30, t);
        Assert.True(d.Progress["a"].Finished);
        UserDataStore.RecordProgress(d, "a", 9, 10, 5, t);
        Assert.Equal(1, d.Stats.BooksFinished);
        Assert.Equal(55, d.Stats.Seconds);
    }

    [Fact]
    public void StreakCountsConsecutiveDays()
    {
        var s = new ReadingStats { Days = { "2027-01-03", "2027-01-04", "2027-01-05", "2027-01-01" } };
        Assert.Equal(3, UserDataStore.Streak(s, new DateTime(2027, 1, 5, 12, 0, 0, DateTimeKind.Utc)));
        Assert.Equal(3, UserDataStore.Streak(s, new DateTime(2027, 1, 6, 12, 0, 0, DateTimeKind.Utc)));
        Assert.Equal(0, UserDataStore.Streak(s, new DateTime(2027, 1, 9, 12, 0, 0, DateTimeKind.Utc)));
    }

    [Fact]
    public void InjectionNeverShrinksOrDuplicates()
    {
        var tag = WebInjectionService.BuildTag(string.Empty, "1");
        Assert.Null(WebInjectionService.SelfTest(tag));
        var html = "<html><body>x</body></html>";
        var once = WebInjectionService.SafeInsert(html, tag);
        Assert.Same(once, WebInjectionService.SafeInsert(once, tag));
        Assert.Equal("<html>no end", WebInjectionService.SafeInsert("<html>no end", tag));
    }

    [Fact]
    public void KillSwitchFollowsTheFile()
    {
        var dir = Path.Combine(Path.GetTempPath(), "cp-ks-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        try
        {
            Assert.False(KillSwitch.IsActiveIn(dir));
            File.WriteAllText(Path.Combine(dir, "DISABLE"), string.Empty);
            Assert.True(KillSwitch.IsActiveIn(dir));
        }
        finally
        {
            Directory.Delete(dir, true);
        }
    }

    [Fact]
    public void CreatorNamesTolerateTypos()
    {
        var q = DiscoverClient.Normalize("  Jonathon HICKMAN! ");
        Assert.Equal("jonathon hickman", q);
        Assert.True(DiscoverClient.Similarity(q, DiscoverClient.Normalize("Jonathan Hickman")) >= 0.9);
        Assert.True(DiscoverClient.Similarity("hickman jonathan", "jonathan hickman") >= 0.99);
        Assert.True(DiscoverClient.Similarity(q, DiscoverClient.Normalize("Tracy Hickman")) < 0.78);
        Assert.True(DiscoverClient.Similarity("spider man", DiscoverClient.Normalize("Jonathan Hickman")) < 0.5);
        Assert.Equal("jose munoz", DiscoverClient.Normalize("José Muñoz"));
    }

    [Fact]
    public void ExactTitlesRankAboveLooseMatches()
    {
        var exact = DiscoverClient.Relevance("invincible", "Invincible", 145, "Image");
        var ironMan = DiscoverClient.Relevance("invincible", "Invincible Iron Man", 62, "Marvel");
        var foreign = DiscoverClient.Relevance("invincible", "Invincible", 12, "Cross Cult");
        var unrelated = DiscoverClient.Relevance("invincible", "The Ossan Newbie Adventurer, Trained to Death by the Most Powerful Party, Became Invincible", 2, "One Peace Books");
        Assert.True(exact > ironMan);
        Assert.True(ironMan > foreign);
        Assert.True(foreign > unrelated);
    }

    [Fact]
    public async System.Threading.Tasks.Task MylarPlainTextAnswersAreNotErrors()
    {
        var factory = new FakeFactory(new StubHandler("OK"));
        var mylar = new Jellyfin.Plugin.ComicsPlus.Core.MylarClient(factory, () => ("http://mylar.test", "k"));
        await mylar.QueueIssueAsync("1", System.Threading.CancellationToken.None);
        await mylar.ForceSearchAsync(System.Threading.CancellationToken.None);
    }

    private sealed class StubHandler : System.Net.Http.HttpMessageHandler
    {
        private readonly string _body;
        public StubHandler(string body) { _body = body; }
        protected override System.Threading.Tasks.Task<System.Net.Http.HttpResponseMessage> SendAsync(System.Net.Http.HttpRequestMessage request, System.Threading.CancellationToken cancellationToken)
            => System.Threading.Tasks.Task.FromResult(new System.Net.Http.HttpResponseMessage(System.Net.HttpStatusCode.OK) { Content = new System.Net.Http.StringContent(_body) });
    }

    private sealed class FakeFactory : System.Net.Http.IHttpClientFactory
    {
        private readonly System.Net.Http.HttpMessageHandler _h;
        public FakeFactory(System.Net.Http.HttpMessageHandler h) { _h = h; }
        public System.Net.Http.HttpClient CreateClient(string name) => new(_h, disposeHandler: false);
    }

    [Fact]
    public async System.Threading.Tasks.Task GetComicsDownloadSavesTheFileInPublisherAndSeriesFolder()
    {
        var root = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "cp-test-" + Guid.NewGuid().ToString("N"));
        System.IO.Directory.CreateDirectory(root);
        try
        {
            var handler = new RoutingHandler();
            var dl = new Jellyfin.Plugin.ComicsPlus.Core.GetComicsDownloader(new FakeFactory(handler), null!, Microsoft.Extensions.Logging.Abstractions.NullLogger<Jellyfin.Plugin.ComicsPlus.Core.GetComicsDownloader>.Instance);
            var posts = await dl.SearchAsync("fantastic four hickman", System.Threading.CancellationToken.None);
            Assert.Single(posts);
            Assert.Equal("Fantastic Four by Jonathan Hickman \u2013 The Complete Collection Vol. 1 (2018)", posts[0].Title);
            var job = dl.Start(posts[0].Url, posts[0].Title, "Marvel", "Fantastic Four By Jonathan Hickman", "2010", "tester", root);
            for (int i = 0; i < 100 && job.Status is "Starting" or "Downloading"; i++) { await System.Threading.Tasks.Task.Delay(50); }
            Assert.Equal("Done", job.Status);
            var file = System.IO.Path.Combine(root, "Marvel", "Fantastic Four By Jonathan Hickman (2010)", "Hickman v01.cbz");
            Assert.True(System.IO.File.Exists(file), job.Error);
            Assert.Equal(5, new System.IO.FileInfo(file).Length);
            Assert.False(Jellyfin.Plugin.ComicsPlus.Core.GetComicsDownloader.IsGetComicsUrl("https://evil.example/x"));
        }
        finally
        {
            System.IO.Directory.Delete(root, true);
        }
    }

    private sealed class RoutingHandler : System.Net.Http.HttpMessageHandler
    {
        protected override System.Threading.Tasks.Task<System.Net.Http.HttpResponseMessage> SendAsync(System.Net.Http.HttpRequestMessage request, System.Threading.CancellationToken cancellationToken)
        {
            var u = request.RequestUri!.ToString();
            System.Net.Http.HttpResponseMessage r;
            if (u.Contains("?s=", StringComparison.Ordinal)) { r = Ok("<h1 class=\"post-title\"><a href=\"https://getcomics.org/marvel/ff-hickman-v1/\">Fantastic Four by Jonathan Hickman &#8211; The Complete Collection Vol. 1 (2018)</a></h1>"); }
            else if (u.Contains("/marvel/", StringComparison.Ordinal)) { r = Ok("<a href=\"https://getcomics.org/dls/abc\" class=\"aio-red\" title=\"Download Now\">"); }
            else { r = Ok("HELLO"); r.Content.Headers.ContentDisposition = new System.Net.Http.Headers.ContentDispositionHeaderValue("attachment") { FileName = "\"Hickman v01.cbz\"" }; }
            return System.Threading.Tasks.Task.FromResult(r);
        }

        private static System.Net.Http.HttpResponseMessage Ok(string body) => new(System.Net.HttpStatusCode.OK) { Content = new System.Net.Http.StringContent(body) };
    }
}
