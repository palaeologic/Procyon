from django.urls import path
from django.views.decorators.csrf import csrf_exempt

from lab.views import LabAPI

urlpatterns = [path("graphql", csrf_exempt(LabAPI.as_view()))]
